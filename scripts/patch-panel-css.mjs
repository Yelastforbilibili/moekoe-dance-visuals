// 把原版 index.css 里「面板用得到但我们抽漏了」的规则补进 vendor/mineradio/css/fx-panel.css
//
// 背景：`vendor/mineradio/css/fx-panel.css` 是抽取子代理按选择器前缀过滤出来的子集
// （#fx- / .fx- / .preset- / #lyric- …）。用户存档区用的是 `.user-archive-*` 一族，
// 过滤规则只写了 `#user-archive`（id），于是 27 条类选择器全被漏掉 ——
// 面板里那一区的按钮因此退回浏览器默认按钮外观（rgb(240,240,240)）。
//
// 本脚本按「选择器里出现给定标记」补齐，且幂等：重复运行时先删掉上次追加的块再追加。

import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const ROOT = process.cwd();
const SOURCE = join(ROOT, '_reference/Mineradio-paused-main/public/css/index.css');
const TARGET = join(ROOT, 'vendor/mineradio/css/fx-panel.css');
const MARK_BEGIN = '/* ==== appended: user-archive (panel uses it, original extraction missed it) ==== */';
const MARK_END = '/* ==== end appended ==== */';

/** 从 CSS 文本里挑出所有选择器包含 marker 的规则块（含规则前的注释不取）。 */
function pickRules(css, marker) {
  const picked = [];
  let i = 0;
  const len = css.length;
  while (i < len) {
    const braceAt = css.indexOf('{', i);
    if (braceAt < 0) break;
    const prelude = css.slice(i, braceAt);
    // 找配对的 }
    let depth = 0;
    let j = braceAt;
    for (; j < len; j++) {
      const ch = css[j];
      if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) {
          j++;
          break;
        }
      }
    }
    const block = css.slice(i, j);
    const selectorPart = prelude.trim();
    if (selectorPart.includes(marker)) picked.push(block.trim());
    i = j;
  }
  return picked;
}

async function main() {
  const source = await readFile(SOURCE, 'utf8');
  const current = await readFile(TARGET, 'utf8');

  // 幂等：去掉上次追加的块
  const beginAt = current.indexOf(MARK_BEGIN);
  const base = beginAt >= 0 ? current.slice(0, beginAt).trimEnd() + '\n' : current;

  const rules = pickRules(source, 'user-archive');
  if (rules.length === 0) throw new Error('index.css 里没找到 user-archive 规则');

  const appended = [MARK_BEGIN, ...rules, MARK_END, ''].join('\n');
  const next = base + '\n' + appended;
  await writeFile(TARGET, next, 'utf8');

  console.log(`[patch-panel-css] 追加 ${rules.length} 条 user-archive 规则 → ${(next.length / 1024).toFixed(1)} KB`);
}

main().catch((err) => {
  console.error('[patch-panel-css] 失败：', err);
  process.exitCode = 1;
});
