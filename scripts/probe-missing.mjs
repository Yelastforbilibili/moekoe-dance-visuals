/**
 * 静态枚举 dist/mineradio-bundle.js 里「引用了但没有定义」的标识符。
 *
 * 原理：typescript 的 checkJs 会把每个自由变量报成 TS2304（Cannot find name）。
 * 这比人工读 62 个模块更可靠，也是 src/port/prologue.js 里 stub 的唯一依据。
 *
 * 用法：node scripts/probe-missing.mjs
 * 输出：终端分组列表 + build/missing-identifiers.json
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const ROOT = process.cwd();
const BUNDLE = path.join(ROOT, 'build', 'mineradio-bundle.js');
if (!existsSync(BUNDLE)) {
  console.error('先跑 node scripts/build-mineradio.mjs');
  process.exit(1);
}

const program = ts.createProgram([BUNDLE], {
  allowJs: true,
  checkJs: true,
  noEmit: true,
  skipLibCheck: true,
  types: [],
  target: ts.ScriptTarget.ESNext,
  lib: ['lib.esnext.d.ts', 'lib.dom.d.ts'],
});

const source = program.getSourceFile(BUNDLE);
const diagnostics = [...program.getSemanticDiagnostics(source), ...program.getSyntacticDiagnostics(source)];

/** 这些 code 说明「名字没定义」，是我们要补的 stub。 */
const MISSING_NAME = new Set([2304, 2552, 2580, 2591]);
/** 其它 code 先收集，帮助判断是不是拼接把语法弄坏了。 */
const other = [];

const byName = new Map();
for (const d of diagnostics) {
  const code = d.code;
  const message = ts.flattenDiagnosticMessageText(d.messageText, ' ');
  if (!MISSING_NAME.has(code)) {
    other.push({ code, message });
    continue;
  }
  const name = /'([^']+)'/.exec(message)?.[1] ?? message;
  let loc = null;
  if (d.start != null && source) {
    const pos = source.getLineAndCharacterOfPosition(d.start);
    loc = { line: pos.line + 1, column: pos.character + 1 };
  }
  const entry = byName.get(name) ?? { name, count: 0, first: loc, code };
  entry.count += 1;
  if (!entry.first && loc) entry.first = loc;
  byName.set(name, entry);
}

const names = [...byName.values()].sort((a, b) => b.count - a.count);

console.log(`[missing] 未定义标识符 ${names.length} 个`);
for (const n of names) {
  console.log(`  TS${n.code}  ${n.name}  ×${n.count}  ${n.first ? `${n.first.line}:${n.first.column}` : ''}`);
}

const dupOther = new Map();
for (const o of other) {
  const key = `TS${o.code}: ${o.message}`;
  dupOther.set(key, (dupOther.get(key) ?? 0) + 1);
}
if (dupOther.size > 0) {
  console.log(`\n[missing] 其它诊断 ${dupOther.size} 类（前 20）：`);
  for (const [key, count] of [...dupOther.entries()].slice(0, 20)) {
    console.log(`  ${key} ×${count}`);
  }
}

const bundleMetaPath = path.join(ROOT, 'build', 'mineradio-bundle.meta.json');
const meta = existsSync(bundleMetaPath) ? JSON.parse(readFileSync(bundleMetaPath, 'utf8')) : {};

writeFileSync(
  path.join(ROOT, 'build', 'missing-identifiers.json'),
  JSON.stringify(
    {
      generatedAt: new Date().toISOString(),
      bundleSha256: meta.sha256 ?? null,
      modules: meta.modules ?? null,
      missing: names,
      otherDiagnostics: [...dupOther.entries()].map(([k, c]) => ({ key: k, count: c })),
    },
    null,
    2
  ),
  'utf8'
);
console.log('\n[missing] 写入 build/missing-identifiers.json');
