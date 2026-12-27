# Issue #1 修复：KRC 语言段的译文行不显示

上游报告：<https://github.com/Yelastforbilibili/moekoe-dance-visuals/issues/1>

## 现象

带 KRC `[language:...]` 翻译段的外语歌，3D 歌词舞台只显示原文，不显示译文（「双语翻译」设为
「多行」也一样）。

## 根因

`src/core/krc.ts` 的 `pickLinesFromSection()` 用 `asStringArray()` 取行：

```ts
function asStringArray(value: unknown): readonly string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string');
}
```

酷狗现在 `[language:...]` Base64 解码后的 `content[type=1].lyricContent`，每一行是一个
「字符串片段数组」：

```json
"lyricContent": [[" "], [" "], ["要是这是场梦"], ["该有多好"], ["至今仍会梦见你"], ...]
```

`asStringArray()` 只保留 `typeof item === 'string'` 的元素，内层数组被全部过滤 →
`pickLinesFromSection()` 返回 `[]` → `translations = []` → `translated` 不会挂到行上 →
`hasTranslation = false`，舞台不显示译文。`type=1` 的识别本身是对的。

## 修法（只改 `src/core/krc.ts`）

- 新增 `lineTextOf(item)`：字符串原样返回；数组把其中的字符串片段 `join('')`；其余返回 `''`。
- 新增 `asLineArray(value)`：`Array.isArray` 时 `map(lineTextOf)`，否则 `null`。
- `pickLinesFromSection()` 改用 `asLineArray()`，并要求该字段**至少有一行非空白**才采用
  （旧逻辑是长度 > 0）。空行（含 `[" "]` 这种只有空白的片段）保留在原位，译文靠下标与正文对齐。
- 组装 `LineFrame` 时 `const translated = (translations[index] ?? '').trim()`：
  纯空白译文按「没有译文」处理，不写 `translated` 字段（否则 `[" "]` 会被当成一行译文）。
- 旧版「纯字符串数组」的 `lyricContent` 同样走 `lineTextOf`，向后兼容。

## 验证（未打开宿主，等用户验收）

| 项 | 结果 |
|---|---|
| 合成 KRC · 新版嵌套数组（5 行正文 / 7 项译文） | 第 3–5 行挂上译文；`[" "]` 的两行不带 `translated`；多片段行拼成「至今仍会梦见你」；`hasTranslation=true` |
| 合成 KRC · 旧版纯字符串数组 | 译文照常挂上 |
| 合成 KRC · 译文段全空白 | `hasTranslation=false`，无 `translated` 字段 |
| `[language:...]` 非法 Base64 | 不抛异常，正文 5 行照常解析 |
| `tsc --noEmit` | 通过（exit 0） |
| 三段构建 + `node build.mjs --prod --deploy` | `content-main.js` 212,105 B；`dist/content-main.js` 与两个扩展目录 SHA-256 前 16 位一致 `A5340577089348AA`；扩展目录 11 个文件 |
| `dist/content-main.js` 产物 | 已含新函数（`ee`：字符串 / 片段数组 / join；`oe`：map；`re`：至少一行非空白才采用） |

真实曲目（`Lemon` / hash `DA60F11F69AFFC7107ADEDE9DD17352A`）与真机舞台的译文显示，需用户验收。

## 改动文件

| 文件 | 说明 |
|---|---|
| `src/core/krc.ts` | 上述解析修复 |
| `docs/issue-1-krc-translations.md` | 本文件 |

未改版本号、未打 tag、未发 Release、未发市场更新申请、未关闭 issue —— 等用户验收后再做。
