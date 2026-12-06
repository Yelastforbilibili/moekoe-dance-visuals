// 大参数版遥控器：把 {cmd, args} 写进文件再发，绕开 PowerShell/命令行长度限制。
//
// 用法：
//   node probe/send.mjs <jsonArgsFile> [--cmd mainEval] [--timeout 90]
//
// jsonArgsFile 内容示例：{ "cmd": "mainEval", "args": { "code": "return 1" } }
// 也接受只有 args 的文件，此时 cmd 取 --cmd。
//
// 原理：POST http://127.0.0.1:8799/cmd → 拿到 job.id → 轮询 probe/out/reports.jsonl
// 里 tag=cmd-ack 且 id 匹配的那一行，打印其 result。

import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.cwd();
const SINK = 'http://127.0.0.1:8799';
const REPORTS = join(ROOT, 'probe/out/reports.jsonl');

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

async function main() {
  const file = process.argv[2];
  if (!file) throw new Error('缺少参数文件路径');
  const spec = JSON.parse(await readFile(file, 'utf8'));
  const cmd = spec.cmd || arg('--cmd', 'mainEval');
  const args = spec.args || spec;
  const timeoutMs = Number(arg('--timeout', '90')) * 1000;

  const res = await fetch(`${SINK}/cmd`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ cmd, args }),
  });
  if (!res.ok) throw new Error(`/cmd 返回 ${res.status}`);
  const { job } = await res.json();
  console.log(`#${job.id} ${cmd} → queued`);

  const started = Date.now();
  let offset = existsSync(REPORTS) ? (await readFile(REPORTS, 'utf8')).length : 0;
  while (Date.now() - started < timeoutMs) {
    await new Promise((r) => setTimeout(r, 250));
    if (!existsSync(REPORTS)) continue;
    const text = await readFile(REPORTS, 'utf8');
    if (text.length <= offset) continue;
    const chunk = text.slice(offset);
    offset = text.length;
    for (const line of chunk.split('\n')) {
      if (!line.trim()) continue;
      let rec;
      try {
        rec = JSON.parse(line);
      } catch {
        continue;
      }
      const ack = rec.report || rec;
      if (ack.tag === 'cmd-ack' && ack.id === job.id) {
        console.log(JSON.stringify(ack.result ?? ack, null, 2));
        return;
      }
    }
  }
  throw new Error(`超时：${timeoutMs / 1000}s 内没有 cmd-ack #${job.id}`);
}

main().catch((err) => {
  console.error('[send] 失败：', err.message);
  process.exitCode = 1;
});
