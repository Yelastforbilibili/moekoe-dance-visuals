/**
 * 把 vendor/mineradio 里切出来的 HTML/CSS 片段变成可被 TypeScript 引入的常量，
 * 并对 CSS 做「只作用于我们的根节点」的收窄（原版这些样式是全局的，直接注入会污染宿主界面）。
 *
 * 输出：src/port/generated/assets.ts（勿手改）
 *
 * CSS 收窄规则：
 *   - `:root` / `@keyframes` / `@font-face` / `@media` 外壳保留（@media 内部的规则逐条处理）
 *   - 选择器里含 `body.` 的整条**不前缀**（这些类名由移植层加到 body 上，`fx-` 前缀已足够唯一）
 *   - 其余选择器统一加前缀 `#moelyrics-overlay `
 *   - 自定义属性 `--x` 改名 `--mr-x`（定义与 var() 用法一起改），避免与宿主的同名变量撞车；
 *     **例外**：移植层 JS 运行时会写入的变量（`collectJsSetVars()` 扫出来的）保留原名，
 *     否则 CSS 里的 `var(--x)` 会落兜底值（色板同色、预设卡无渐变等）
 */
import { readdirSync, readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const VENDOR = path.join(ROOT, 'vendor', 'mineradio');
const OUT = path.join(ROOT, 'src', 'port', 'generated', 'assets.ts');
const ROOT_SELECTOR = '#moelyrics-overlay';

function readIfExists(rel) {
  const abs = path.join(VENDOR, rel);
  return existsSync(abs) ? readFileSync(abs, 'utf8') : null;
}

/* ---------------- CSS 收窄 ---------------- */

/** 按顶层分割 CSS：返回 [{type:'rule'|'at', ...}]，@media/@supports 会带 children。 */
function parseCss(css) {
  const nodes = [];
  let index = 0;
  const length = css.length;

  const skipComment = () => {
    if (css.startsWith('/*', index)) {
      const end = css.indexOf('*/', index + 2);
      index = end === -1 ? length : end + 2;
      return true;
    }
    return false;
  };

  /** 从 index 处读取到与 open 配对的 close，返回内部文本与结束位置 */
  const readBlock = (open, close) => {
    let depth = 0;
    const start = index;
    while (index < length) {
      const ch = css[index];
      if (ch === '\\') {
        index += 2;
        continue;
      }
      if (ch === '"' || ch === "'") {
        const quote = ch;
        index += 1;
        while (index < length && css[index] !== quote) {
          if (css[index] === '\\') index += 1;
          index += 1;
        }
        index += 1;
        continue;
      }
      if (ch === open) depth += 1;
      else if (ch === close) {
        depth -= 1;
        if (depth === 0) {
          const inner = css.slice(start + 1, index);
          index += 1;
          return inner;
        }
      }
      index += 1;
    }
    return css.slice(start + 1);
  };

  while (index < length) {
    if (skipComment()) continue;
    if (css.startsWith('@', index)) {
      const atStart = index;
      while (index < length && css[index] !== '{' && css[index] !== ';') index += 1;
      const prelude = css.slice(atStart, index).trim();
      if (css[index] === ';') {
        index += 1;
        nodes.push({ type: 'at-statement', text: prelude + ';' });
        continue;
      }
      const inner = readBlock('{', '}');
      nodes.push({ type: 'at', prelude, children: parseCss(inner) });
      continue;
    }
    const selStart = index;
    while (index < length && css[index] !== '{' && css[index] !== '}') index += 1;
    const selector = css.slice(selStart, index).trim();
    if (css[index] !== '{') {
      if (selector !== '') nodes.push({ type: 'raw', text: selector });
      continue;
    }
    const body = readBlock('{', '}');
    if (selector !== '') nodes.push({ type: 'rule', selector, body });
  }
  return nodes;
}

function splitSelectors(selector) {
  const parts = [];
  let depth = 0;
  let current = '';
  for (const ch of selector) {
    if (ch === '(' || ch === '[') depth += 1;
    if (ch === ')' || ch === ']') depth -= 1;
    if (ch === ',' && depth === 0) {
      parts.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  if (current.trim() !== '') parts.push(current.trim());
  return parts;
}

function scopeSelector(selector) {
  const parts = splitSelectors(selector);
  const scoped = parts.map((part) => {
    if (part === '') return part;
    if (part.includes('body.')) return part; // 由移植层挂在 body 上的状态类，保持全局但类名唯一
    if (part.startsWith(ROOT_SELECTOR) || part.startsWith('#moelyrics')) return part;
    if (part === ':root') return ROOT_SELECTOR; // 变量定义挪到我们的根上
    if (/^(html|:root)\b/.test(part)) return part.replace(/^(html|:root)/, ROOT_SELECTOR);
    return `${ROOT_SELECTOR} ${part}`;
  });
  return scoped.join(', ');
}

function serializeCss(nodes, indent = '') {
  let out = '';
  for (const node of nodes) {
    if (node.type === 'at-statement') {
      out += `${indent}${node.text}\n`;
      continue;
    }
    if (node.type === 'raw') {
      out += `${indent}${node.text}\n`;
      continue;
    }
    if (node.type === 'at') {
      const keepAsIs = /^@(keyframes|-webkit-keyframes|font-face|charset|import)/.test(node.prelude);
      if (keepAsIs) {
        out += `${indent}${node.prelude} {\n${serializeCss(node.children, '  ')}${indent}}\n`;
        continue;
      }
      out += `${indent}${node.prelude} {\n${serializeCss(node.children, '  ')}${indent}}\n`;
      continue;
    }
    const scoped = /^@(keyframes|-webkit-keyframes|font-face)/.test(node.selector) ? node.selector : scopeSelector(node.selector);
    out += `${indent}${scoped} {${node.body}}\n`;
  }
  return out;
}

function renameCustomProps(css, keep) {
  // 注意：正则捕获组不含 `--` 前缀，而 keep 里存的是带前缀的名字（`--swatch`），所以要补齐
  return css.replace(/--([a-zA-Z][\w-]*)/g, (whole, name) => (keep.has(`--${name}`) ? whole : `--mr-${name}`));
}

/**
 * 移植层 JS 会在运行时写这些自定义属性（`style.setProperty('--x', …)` 或
 * innerHTML 里的 `style="--x:…"`）。CSS 侧**必须保留原名**，否则 var() 找不到 → 全部落到
 * 兜底值（症状：歌词色板 18 个方块同色、预设卡失去 accent 渐变、玻璃/自定义背景全失效）。
 */
function collectJsSetVars() {
  const keep = new Set();
  const addFrom = (text) => {
    for (const m of text.matchAll(/setProperty\(\s*['"](--[a-zA-Z][\w-]*)['"]/g)) keep.add(m[1]);
    for (const m of text.matchAll(/(--[a-zA-Z][\w-]*)\s*:/g)) keep.add(m[1]);
  };
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(abs);
      else if (/\.(js|html)$/.test(entry.name)) addFrom(readFileSync(abs, 'utf8'));
    }
  };
  walk(path.join(VENDOR, 'modules'));
  walk(path.join(VENDOR, 'html'));
  keep.delete('--moz'); // 兜底：正则不会命中它，留个显式说明
  return keep;
}

const JS_SET_VARS = collectJsSetVars();

function scopeCss(css) {
  const nodes = parseCss(css);
  const scoped = serializeCss(nodes);
  return `${renameCustomProps(scoped, JS_SET_VARS)}`;
}

/* ---------------- 主流程 ---------------- */

const fragments = {
  CANVAS_CONTAINER_HTML: 'html/canvas-container.html',
  STAGE_LYRICS_HTML: null, // 原版是空 div，我们自己拼，不需要切片
  SONIC_MONITOR_HTML: 'html/sonic-monitor.html',
  FX_FAB_HTML: 'html/fx-fab.html',
  FX_PANEL_HTML: 'html/fx-panel.html',
};

/* 构建期 HTML 补丁（vendor 原文之外唯一的差异，逐条断言命中次数）。
 * 目前只有一处：译文间距滑条的下限 0.28 → 0.1。 */
const HTML_PATCHES = [
  {
    id: 'translation-gap-min',
    file: 'html/fx-panel.html',
    find: '<input id="fx-lyrictranslationgap" type="range" min="0.28"',
    replace: '<input id="fx-lyrictranslationgap" type="range" min="0.1"',
    count: 1,
  },
];

function applyHtmlPatches(rel, text) {
  for (const patch of HTML_PATCHES) {
    if (patch.file !== rel) continue;
    const occurrences = text.split(patch.find).length - 1;
    if (occurrences !== patch.count) {
      throw new Error(
        `html patch ${patch.id}: 期望命中 ${patch.count} 次，实际 ${occurrences} 次（${patch.file}）`
      );
    }
    text = text.split(patch.find).join(patch.replace);
  }
  return text;
}

const constants = [];
const missing = [];

for (const [name, rel] of Object.entries(fragments)) {
  if (rel === null) continue;
  let text = readIfExists(rel);
  if (text === null) {
    missing.push(rel);
    continue;
  }
  text = applyHtmlPatches(rel, text);
  constants.push(`export const ${name} = ${JSON.stringify(text)};`);
}

const panelCss = readIfExists('css/fx-panel.css');
if (panelCss === null) missing.push('css/fx-panel.css');
else constants.push(`export const FX_PANEL_CSS = ${JSON.stringify(scopeCss(panelCss))};`);

const overlayCssPath = path.join(ROOT, 'src', 'port', 'overlay.css');
const overlayCss = existsSync(overlayCssPath) ? readFileSync(overlayCssPath, 'utf8') : '';
constants.push(`export const OVERLAY_CSS = ${JSON.stringify(overlayCss)};`);

if (missing.length > 0) {
  console.error(`[assets] 缺少片段：${missing.join(', ')}\n先跑抽取（vendor/mineradio/）。`);
  process.exitCode = 1;
}

mkdirSync(path.dirname(OUT), { recursive: true });
writeFileSync(
  OUT,
  `/* 生成文件 —— 由 scripts/build-assets.mjs 产出，勿手改。\n * 来源：Mineradio (GPL-3.0) 的 index.html / index.css 子集。\n */\n` +
    `${constants.join('\n\n')}\n`,
  'utf8'
);

const sizes = Object.fromEntries(
  constants.map((line) => {
    const name = /^export const (\w+)/.exec(line)?.[1] ?? '?';
    return [name, line.length];
  })
);
console.log('[assets] 写入 src/port/generated/assets.ts', JSON.stringify(sizes));
