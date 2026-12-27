/**
 * 把 vendor/mineradio/modules/ 的 62 个模块「逐字」拼成一个可执行 bundle。
 *
 * 设计约束（docs/07-实施计划.md）：
 * - 模块文本不做任何格式化/压缩，只允许 PATCHES 里声明的替换；
 * - 每个 patch 必须断言命中次数，命中数不符即构建失败；
 * - 三个 vendor 库（three r128 / gsap / music-tempo）先放进沙箱执行，再把结果作为
 *   参数注入模块作用域 —— 避免污染宿主 window，也避免与宿主自带 three 冲突；
 * - 模块整体包一层 IIFE：这与原版「拼接成一个 inline script」语义等价（单一共享词法作用域），
 *   同时把顶层 var/function 留在函数作用域内。
 *
 * 输出：build/mineradio-bundle.js + build/mineradio-bundle.meta.json（再由 build.mjs 追加进 content-main.js）
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';

const ROOT = process.cwd();
const VENDOR = path.join(ROOT, 'vendor', 'mineradio');
const OUT_DIR = path.join(ROOT, 'build');

function read(rel) {
  return readFileSync(path.join(VENDOR, rel), 'utf8');
}

function bytes(rel) {
  return readFileSync(path.join(VENDOR, rel));
}

/** 允许的补丁白名单：同一文件可以有多条，每条都必须精确命中 count 次。 */
const PATCHES = [
  {
    id: 'tempo-worker-script-url',
    file: '03-beat/00-tempo-worker-cache-prefetch.js',
    find: "scriptUrl: location.origin + '/vendor/music-tempo.min.js'",
    replace: 'scriptUrl: MR.tempoScriptUrl',
    count: 1,
    why: 'content script 下 location.origin 指向宿主，worker 内 importScripts 会 404',
  },
  {
    id: 'tempo-eval-fallback',
    file: '03-beat/00-tempo-worker-cache-prefetch.js',
    find:
      "  musicTempoLoadPromise = fetch('/vendor/music-tempo.min.js')\n" +
      '    .then(function (resp) {\n' +
      "      if (!resp.ok) throw new Error('music-tempo load failed: ' + resp.status);\n" +
      '      return resp.text();\n' +
      '    })\n' +
      '    .then(function (code) {\n' +
      '      (0, eval)(code);\n' +
      '      return window.MusicTempo || null;\n' +
      '    })\n' +
      '    .catch(function (err) {\n' +
      "      console.warn('music-tempo dynamic load failed:', err);\n" +
      '      return null;\n' +
      '    });',
    replace:
      '  musicTempoLoadPromise = Promise.resolve()\n' +
      '    .then(function () { return MR.musicTempo(); })\n' +
      '    .catch(function (err) {\n' +
      "      console.warn('music-tempo dynamic load failed:', err);\n" +
      '      return null;\n' +
      '    });',
    count: 1,
    why: 'MV3 下 (0,eval) 需要 unsafe-eval；改为直接返回构建期内置的 music-tempo',
  },
  {
    id: 'skull-asset-url',
    file: '02-visual/01-float-skull-backcover.js',
    find: "fetch('assets/skull-decimation-points.bin?v=regular-surface-teeth-soften-20260621', { cache: 'reload' })",
    replace: 'fetch(MR.skullBinUrl, { cache: \'reload\' })',
    count: 1,
    why: '相对路径在宿主页面上指向 MoeKoe 自己的 assets，必须走扩展 URL',
  },
  /* ---- 译文间距（上游默认 0.92 / 下限 0.28 → 默认 0.28 / 下限 0.1） ---- */
  {
    id: 'translation-gap-default',
    file: '00-state/04-fx-defaults.js',
    find: '  lyricTranslationGap: 0.92,\n',
    replace: '  lyricTranslationGap: 0.28,\n',
    count: 1,
    why: '译文间距默认值改为 0.28（用户 2026-12-27 决定）',
  },
  {
    id: 'translation-gap-range-persist-raw',
    file: '02-visual/04-visual-settings-persistence.js',
    find: 'lyricTranslationGap: layoutNumber(raw.lyricTranslationGap, fxDefaults.lyricTranslationGap, 0.28, 2.20)',
    replace: 'lyricTranslationGap: layoutNumber(raw.lyricTranslationGap, fxDefaults.lyricTranslationGap, 0.1, 2.20)',
    count: 1,
    why: '已保存布局的允许下限 0.28 → 0.1',
  },
  {
    id: 'translation-gap-range-persist-fx',
    file: '02-visual/04-visual-settings-persistence.js',
    find: 'lyricTranslationGap: layoutNumber(fx.lyricTranslationGap, fxDefaults.lyricTranslationGap, 0.28, 2.20)',
    replace: 'lyricTranslationGap: layoutNumber(fx.lyricTranslationGap, fxDefaults.lyricTranslationGap, 0.1, 2.20)',
    count: 2,
    why: '自动保存/快照两处写入同一条 clamp，下限 0.28 → 0.1',
  },
  {
    id: 'translation-gap-range-value',
    file: '02-visual/08-lyrics-display-modes.js',
    find: 'Number(fx && fx.lyricTranslationGap), 0.28, 2.20);',
    replace: 'Number(fx && fx.lyricTranslationGap), 0.1, 2.20);',
    count: 1,
    why: 'lyricTranslationGapValue() 的运行时 clamp 下限 0.28 → 0.1',
  },
  {
    id: 'translation-gap-range-archive',
    file: '07-fx/00-preset-archive-data.js',
    find: "archiveNumber(raw, 'lyricTranslationGap', fxDefaults.lyricTranslationGap, 0.28, 2.20)",
    replace: "archiveNumber(raw, 'lyricTranslationGap', fxDefaults.lyricTranslationGap, 0.1, 2.20)",
    count: 1,
    why: '用户存档/分享码解码时的下限 0.28 → 0.1',
  },
  {
    id: 'translation-gap-range-bind',
    file: '07-fx/07-bindings-shelf-immersive.js',
    find: "if (pair[1] === 'lyricTranslationGap') fx.lyricTranslationGap = clampRange(fx.lyricTranslationGap, 0.28, 2.20);",
    replace: "if (pair[1] === 'lyricTranslationGap') fx.lyricTranslationGap = clampRange(fx.lyricTranslationGap, 0.1, 2.20);",
    count: 1,
    why: '滑条 input 时的 clamp 下限 0.28 → 0.1',
  },
  {
    id: 'translation-gap-visual-low-end',
    file: '02-visual/08-lyrics-display-modes.js',
    find: '  return clampRange(0.98 + (gap - 0.28) * 0.36 + Math.max(0, scale - 0.66) * 0.12, 0.92, 2.20);\n',
    replace:
      '  var visualBase = gap < 0.28 ? (0.98 * gap / 0.28) : (0.98 + (gap - 0.28) * 0.36);\n' +
      '  return clampRange(visualBase + Math.max(0, scale - 0.66) * 0.12, 0.30, 2.20);\n',
    count: 1,
    why: '下限降到 0.1 后公式仍以 0.28 为基线并钳在 0.92：0.1→0.92、0.28→0.98 几乎无差别。0.28 以下按比例线性（0.1→0.35），0.28 以上保持原式',
  },
  {
    id: 'translation-gap-slot-floor',
    file: '02-visual/08-lyrics-display-modes.js',
    find: '  return clampRange(lyricTranslationVisualGapValue() + 0.82 + lyricTranslationScaleValue() * 0.14, 1.78, 2.88);',
    replace: '  return clampRange(lyricTranslationVisualGapValue() + 0.82 + lyricTranslationScaleValue() * 0.14, 1.10, 2.88);',
    count: 1,
    why: '主行槽步长下限 1.78 是按旧 vg≥0.98 定的，会把低区间效果吃掉；降到 1.10',
  },
  /* ---- 「显示与翻译」组内的小节标题：歌词显示设置 / 翻译显示设置 ---- */
  {
    id: 'console-section-helper',
    file: '07-fx/09-console-workspace.js',
    find: "function fxConsoleItem(ref, title, aliases, history) {\n  return {\n    ref: ref,\n    title: title,\n    aliases: aliases || '',\n    history: history !== false\n  };\n}\n",
    replace:
      "function fxConsoleItem(ref, title, aliases, history) {\n  return {\n    ref: ref,\n    title: title,\n    aliases: aliases || '',\n    history: history !== false\n  };\n}\n" +
      '\nfunction fxConsoleSection(title) {\n  return { section: title };\n}\n',
    count: 1,
    why: '布局里的小节标题伪条目（不是控件，不进 registry）',
  },
  {
    id: 'console-section-display-items',
    file: '07-fx/09-console-workspace.js',
    find:
      "      { key: 'display', title: '显示与翻译', hint: '歌词来源、行数和双语译文', open: true, items: [\n" +
      "        fxConsoleItem('lyric-source-seg', '歌词来源', '原词 自定义歌词', false),\n" +
      "        fxConsoleItem('lyric-display-mode-seg', '歌词行数', '单行 双行 三行 沉浸 自定义'),\n" +
      "        fxConsoleItem('fx-lyriccustomlines', '显示行数', '自定义歌词行数'),\n" +
      "        fxConsoleItem('lyric-translation-mode-seg', '双语翻译', '译文 当前 双行 多行 关闭'),\n",
    replace:
      "      { key: 'display', title: '显示与翻译', hint: '歌词来源、行数和双语译文', open: true, items: [\n" +
      "        fxConsoleSection('歌词显示设置'),\n" +
      "        fxConsoleItem('lyric-source-seg', '歌词来源', '原词 自定义歌词', false),\n" +
      "        fxConsoleItem('lyric-display-mode-seg', '歌词行数', '单行 双行 三行 沉浸 自定义'),\n" +
      "        fxConsoleItem('fx-lyriccustomlines', '显示行数', '自定义歌词行数'),\n" +
      "        fxConsoleSection('翻译显示设置'),\n" +
      "        fxConsoleItem('lyric-translation-mode-seg', '双语翻译', '译文 当前 双行 多行 关闭'),\n",
    count: 1,
    why: '在「显示与翻译」组内插入两个小节标题（歌词显示设置 / 翻译显示设置）',
  },
  {
    id: 'console-section-render',
    file: '07-fx/09-console-workspace.js',
    find:
      '      groupMeta.items.forEach(function (item) {\n' +
      '        fxConsoleAppendItem(body, tabMeta, groupMeta, item, state);\n' +
      '      });\n',
    replace:
      '      groupMeta.items.forEach(function (item) {\n' +
      '        if (item.section) {\n' +
      "          var sectionLabel = document.createElement('div');\n" +
      "          sectionLabel.className = 'fx-section-label fx-console-section-label';\n" +
      "          sectionLabel.setAttribute('role', 'heading');\n" +
      "          sectionLabel.setAttribute('aria-level', '3');\n" +
      '          sectionLabel.textContent = item.section;\n' +
      '          state.toggleGrid = null;\n' +
      '          body.appendChild(sectionLabel);\n' +
      '          return;\n' +
      '        }\n' +
      '        fxConsoleAppendItem(body, tabMeta, groupMeta, item, state);\n' +
      '      });\n',
    count: 1,
    why: '渲染小节标题（复用面板已有 .fx-section-label 样式）',
  },
];

function applyPatches(files) {
  const hits = [];
  for (const patch of PATCHES) {
    const src = files.get(patch.file);
    if (src === undefined) throw new Error(`patch ${patch.id}: 文件不在移植集合里: ${patch.file}`);
    const occurrences = src.split(patch.find).length - 1;
    if (occurrences !== patch.count) {
      throw new Error(
        `patch ${patch.id}: 期望命中 ${patch.count} 次，实际 ${occurrences} 次（${patch.file}）。` +
          `上游文件可能被改动过，请核对 docs/research/D-port-manifest.md 里记录的原文。`
      );
    }
    files.set(patch.file, src.split(patch.find).join(patch.replace));
    hits.push({ id: patch.id, file: patch.file, count: occurrences });
  }
  return hits;
}

const manifest = JSON.parse(read('MANIFEST.json'));
const order = manifest.loaderOrder ?? [];
if (!Array.isArray(order) || order.length === 0) throw new Error('MANIFEST.json 缺少 loaderOrder');

const files = new Map();
const fileStats = [];
for (const rel of order) {
  const buf = bytes(path.join('modules', rel));
  files.set(rel, buf.toString('utf8'));
  fileStats.push({ path: rel, bytes: buf.length });
}

const patchHits = applyPatches(files);

/** 把 UMD 库跑进沙箱对象，返回导出（避免污染宿主 window）。
 *
 * 两个坑（实测）：
 *   - three r128 的 UMD 头优先用 `globalThis`（`t = typeof globalThis !== 'undefined' ? globalThis : t || self`），
 *     只把 `this` 绑到沙箱不够，它仍会把 THREE 挂到真 window；所以用同名参数把 `globalThis` 遮住。
 *   - gsap 头是 `(t = t || self).window = t.window || {}`，导出落在 `t.window` 上而不是 `t` 上，
 *     所以沙箱产出要从 `sandbox.window[名字]` 兜回来。
 */
function sandboxed(rel, globalName) {
  const src = read(rel);
  return (
    `(function () {\n` +
    `  var __sandbox = {};\n` +
    `  (function (globalThis, module, exports, define, require) {\n` +
    src +
    `\n  }).call(__sandbox, __sandbox, void 0, void 0, void 0, void 0);\n` +
    `  var __out = __sandbox[${JSON.stringify(globalName)}];\n` +
    `  if (!__out && __sandbox.window) __out = __sandbox.window[${JSON.stringify(globalName)}];\n` +
    `  return __out || null;\n` +
    `})()`
  );
}

/** 必须在真实 window 上执行的库（gsap）。
 *
 * 62 个模块里 24 处是 `window.gsap.to/fromTo/killTweensOf`（没有一处用裸 `gsap`），
 * 所以它必须像原版那样挂在页面的 window 上；宿主 package.json 里没有 gsap，
 * 不会覆盖宿主自己的库（docs/07 §8 已记录这条全局污染）。
 */
function pageScoped(rel, globalName) {
  const src = read(rel);
  return (
    `(function () {\n` +
    `  (function () {\n` +
    src +
    `\n  }).call(window);\n` +
    `  return window[${JSON.stringify(globalName)}] || null;\n` +
    `})()`
  );
}

const prologue = readFileSync(path.join(ROOT, 'src', 'port', 'prologue.js'), 'utf8');
const stubs = readFileSync(path.join(ROOT, 'src', 'port', 'stubs.js'), 'utf8');
const epiloguePath = path.join(ROOT, 'src', 'port', 'epilogue.js');
const epilogue = existsSync(epiloguePath) ? readFileSync(epiloguePath, 'utf8') : '';

/* 两个「音域回响」预设脚本（D5：motion 页签 6 组全搬）。
 * 它们自己写死 `})(window)` 把导出挂到 window.MineradioSonicTopography / MineradioSonicWorkshop，
 * 而移植模块里既有 `window.MineradioSonicWorkshop` 判断、又有裸标识符调用 —— 两处都要成立，
 * 所以只能挂真实 window（这 2 个名字进入宿主全局，已在 docs/07 §8 记录）。
 * 必须放在 62 模块**之后**：模块顶层求值时它们碰不到这两个名字，但先把全局铺好更安全。 */
const presetText = ['sonic-topography-preset.js', 'sonic-workshop-preset.js']
  .map((name) => {
    let src = read(path.join('presets', name));
    if (name === 'sonic-workshop-preset.js') {
      /* 桥页面地址：原版是页面相对路径 `vendor/sonic-workshop/mineradio-bridge.html`，
       * 在我们这里会 404（宿主 origin 下没有这个目录），改由 adapter 注入扩展 URL。
       * 见 src/manifest.json 的 web_accessible_resources 与 build.mjs 的 RUNTIME_ASSETS。 */
      const find = "iframe.src = BRIDGE_SRC;";
      const occurrences = src.split(find).length - 1;
      if (occurrences !== 1) {
        throw new Error(`preset wizard-bridge-src: 期望命中 1 次，实际 ${occurrences} 次（presets/${name}）`);
      }
      src = src.replace(find, 'iframe.src = (MR.workshopBridgeUrl || BRIDGE_SRC);');
    }
    return `/* ===== presets/${name} ===== */\n${src}`;
  })
  .join('\n;\n');

const moduleText = order
  .map((rel) => `/* ===== ${rel} ===== */\n${files.get(rel)}`)
  .join('\n;\n');

/* ============================================================
 *  内联事件处理器的函数表
 *
 *  面板 HTML 里的 122 个 onclick / 4 个 oninput / 2 个 onmousemove|leave 是内联属性，
 *  宿主页面 CSP 的 script-src 没有 'unsafe-inline' —— 属性里的代码不会执行。
 *  epilogue 用事件委托把属性字符串解析成「函数名 + 字面量实参」，再按名字查这张表。
 *
 *  这张表必须在**同一个函数作用域**里生成：62 个模块的顶层 function 声明
 *  在 sloppy mode 下是函数作用域内的声明，包进 IIFE 之后只有同作用域的代码能按名取到。
 *  `typeof X === 'function' ? X : null` 对未声明标识符也安全（typeof 不抛）。
 * ============================================================ */
const HTML_FRAGMENTS = ['fx-panel.html', 'fx-fab.html', 'canvas-container.html', 'sonic-monitor.html'];
const inlineCallNames = new Set();
const inlineNonCall = new Set();
for (const name of HTML_FRAGMENTS) {
  const file = path.join(VENDOR, 'html', name);
  if (!existsSync(file)) continue;
  const html = readFileSync(file, 'utf8');
  const attrRe = /\son(?:click|input|change|mousemove|mouseleave)\s*=\s*"([^"]*)"/g;
  let m;
  while ((m = attrRe.exec(html)) !== null) {
    const raw = m[1].trim();
    if (raw === '') continue;
    const call = /^([A-Za-z_$][\w$]*)\s*\([^]*\)\s*;?$/.exec(raw);
    if (call) inlineCallNames.add(call[1]);
    else inlineNonCall.add(raw); /* 5 种形态：classList.toggle / .click()，epilogue 里单独处理 */
  }
}
const inlineHandlerTable = (() => {
  /* 名字来源三条：
   *   ① 四个 HTML 片段里的 on*="name(...)"；
   *   ② 62 个模块的**顶层 `function name(`** —— 运行时用 innerHTML 生成的控件
   *      （预设卡 `setPreset(i)`、歌词色 `setLyricColor(...)` 等）只存在于模块源码里，
   *      HTML 里根本没有这些属性，只扫 HTML 会漏（P1 实测：预设卡点了没反应，
   *      报告里 missing: ["setPreset=undefined"]）；
   *   ③ 模块源码里出现过的 on*="name(...)" 模板串，兜住 ① ② 都没覆盖的情况。
   * 全部用 `typeof X === 'function' ? X : null`，未声明也不会抛（typeof 是安全的）。 */
  for (const rel of order) {
    const src = files.get(rel);
    const declRe = /^(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/gm;
    let d;
    while ((d = declRe.exec(src)) !== null) inlineCallNames.add(d[1]);
    const attrRe = /\bon(?:click|input|change|mousemove|mouseleave)\s*=\s*["'`]([A-Za-z_$][\w$]*)\s*\(/g;
    let a;
    while ((a = attrRe.exec(src)) !== null) inlineCallNames.add(a[1]);
  }
  const names = [...inlineCallNames].filter((n) => /^[A-Za-z_$][\w$]*$/.test(n)).sort();
  return (
    `/* ===== 内联事件处理器函数表（构建期生成，${names.length} 个名字）===== */\n` +
    `var __MR_HANDLERS = {\n` +
    names.map((name) => `  ${name}: typeof ${name} === 'function' ? ${name} : null`).join(',\n') +
    `\n};\n`
  );
})();

const out = `/*! Mineradio 歌词舞台 / 视觉控制台 — 逐字移植包
 * 来源：Mineradio (GPL-3.0)，见 NOTICE.md
 * 生成：scripts/build-mineradio.mjs —— 不要手改本文件
 * 模块数：${order.length}
 * 补丁：${patchHits.map((h) => h.id).join(', ')}
 */
(function () {
  /* 注意：这里不能加 'use strict' —— 原版是 sloppy mode 的内联 script，
   * 若模块里有隐式全局赋值，严格模式会直接抛 ReferenceError，行为就变了。 */
  try {
  var THREE = ${sandboxed('vendor/three.r128.min.js', 'THREE')};
  var gsap = ${pageScoped('vendor/gsap.min.js', 'gsap')};
  var MusicTempoBundle = ${sandboxed('vendor/music-tempo.min.js', 'MusicTempo')};
  /* 启动自检：三个库任何一个为空都意味着后面会在某个渲染调用里炸，早点暴露。 */
  window.__moelyricsVendor = {
    three: THREE ? String(THREE.REVISION || '') : null,
    gsap: gsap ? String(gsap.version || '') : null,
    tempo: MusicTempoBundle ? typeof MusicTempoBundle : null
  };
  window.__moelyricsLaunch = function (env) {
    (function (THREE, gsap, localStorage, desktopWindow, MR) {
${prologue}
/* ============================================================
 *  内联事件处理器函数表（fx-panel.html 的 onclick 等属性靠它落地）
 * ============================================================ */
${inlineHandlerTable}
/* ============================================================
 *  document 外观 —— 宿主没有 Mineradio 的应用界面（见 prologue 第 3 节）
 *  必须在 62 个模块之前建立：一批模块在顶层就给自家界面挂事件。
 * ============================================================ */
var document = __mrCreateDocumentFacade(window.document);
/* ============================================================
 *  stubs.js —— 宿主侧缺失标识符替身（97 项，见 build/missing-identifiers.json）
 * ============================================================ */
${stubs}
/* ============================================================
 *  以下 62 个模块为 Mineradio 原文（GPL-3.0），仅允许白名单补丁
 * ============================================================ */
${moduleText}
/* ============================================================
 *  预设脚本（原文）：音域回响 Sonic-Topography / Wallpaper Engine
 * ============================================================ */
${presetText}
${epilogue}
    })(THREE, gsap, env.storage, env.desktopWindow, env.MR);
  };
  } catch (error) {
    /* content script 的 MAIN world 异常不会进我们的诊断环，只能暂存到 window 上；
     * session 启动时会把它读出来记进 diagnostics，避免「白屏且无任何线索」。 */
    window.__moelyricsBootError = {
      message: String((error && error.message) || error),
      stack: String((error && error.stack) || '').slice(0, 1200)
    };
    try { console.error('[moelyrics] 移植包启动失败', error); } catch (_e) { /* ignore */ }
  }
})();
`;

mkdirSync(OUT_DIR, { recursive: true });
const bundlePath = path.join(OUT_DIR, 'mineradio-bundle.js');
writeFileSync(bundlePath, out, 'utf8');

const meta = {
  generatedAt: new Date().toISOString(),
  modules: order.length,
  bytes: Buffer.byteLength(out, 'utf8'),
  lines: out.split('\n').length,
  sha256: createHash('sha256').update(out).digest('hex'),
  patchHits,
  fileStats,
};
writeFileSync(path.join(OUT_DIR, 'mineradio-bundle.meta.json'), JSON.stringify(meta, null, 2), 'utf8');

const kb = (meta.bytes / 1024).toFixed(1);
console.log(`[mineradio] 模块 ${meta.modules} 个 → ${kb} KB / ${meta.lines} 行`);
console.log(`[mineradio] 补丁 ${patchHits.length} 处：${patchHits.map((h) => h.id).join(', ')}`);
console.log(`[mineradio] 输出 ${path.relative(ROOT, bundlePath)}`);
