#!/usr/bin/env node
/* M0 探针接收端 + 遥控通道。
 *
 * 上报：  POST /report            （探针 → 开发侧，落盘 reports.jsonl 并打印一行摘要）
 * 遥控：  POST /cmd               （开发侧 → 探针，入队一条命令，body: {cmd, target?, ...args}）
 *         GET  /poll?from=isolated（探针轮询，取走一条属于它的命令）
 *         GET  /cmds              （查看队列）
 * 健康：  GET  /health
 *
 * 用法：node probe/sink.mjs   （默认端口 8799，可用 PORT 覆盖）
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PORT = Number(process.env.PORT || 8799);
const here = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.join(here, 'out');
fs.mkdirSync(outDir, { recursive: true });
const jsonlPath = path.join(outDir, 'reports.jsonl');

const trunc = (v, n = 260) => {
  const s = typeof v === 'string' ? v : JSON.stringify(v);
  return s && s.length > n ? s.slice(0, n) + '…' : s;
};

// ---------------- 命令队列 ----------------
/** @type {{id:number, target:string, cmd:string, args:Record<string,unknown>, createdAt:number}[]} */
const queue = [];
let nextId = 1;

const enqueue = (spec) => {
  const job = {
    id: nextId++,
    target: typeof spec.target === 'string' && spec.target ? spec.target : 'any',
    cmd: String(spec.cmd || ''),
    args: spec.args && typeof spec.args === 'object' ? spec.args : {},
    createdAt: Date.now()
  };
  queue.push(job);
  return job;
};

const takeFor = (from) => {
  const i = queue.findIndex((j) => j.target === 'any' || j.target === from);
  if (i < 0) return null;
  return queue.splice(i, 1)[0];
};

// ---------------- 上报 ----------------
const handle = (raw, via) => {
  let obj;
  try { obj = JSON.parse(raw); } catch { obj = { raw: String(raw).slice(0, 500) }; }
  const line = { at: new Date().toISOString(), via, ...obj };
  fs.appendFileSync(jsonlPath, JSON.stringify(line) + '\n');
  const side = obj.origin || '?';
  const tag = obj.tag || '?';
  const bits = [];
  if (obj.checks) bits.push('checks=' + trunc(obj.checks));
  if (obj.webgl) bits.push('webgl=' + trunc(obj.webgl));
  if (obj.krc) bits.push('krc=' + trunc(obj.krc));
  if (obj.audio && Object.keys(obj.audio).length) bits.push('audio=' + trunc(obj.audio));
  if (obj.bridge) bits.push('bridge=' + trunc(obj.bridge));
  if (obj.ui) bits.push('ui=' + trunc(obj.ui));
  if (obj.state) bits.push('state=' + trunc(obj.state, 500));
  if (obj.result) bits.push('result=' + trunc(obj.result, 500));
  if (obj.summary) bits.push('summary=' + trunc(obj.summary, 400));
  if (obj.errors && obj.errors.length) bits.push('ERRORS=' + trunc(obj.errors, 400));
  console.log(`[${line.at}] <${side}> ${tag} via=${via} ${bits.join(' | ')}`);
};

const readBody = (req) => new Promise((resolve) => {
  let body = '';
  req.on('data', (c) => {
    body += c;
    if (body.length > 4_000_000) req.destroy();
  });
  req.on('end', () => resolve(body));
});

const json = (res, code, obj) => {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' }).end(JSON.stringify(obj));
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'content-type');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  if (req.method === 'OPTIONS') { res.writeHead(204).end(); return; }

  if (url.pathname === '/report' && req.method === 'POST') {
    const body = await readBody(req);
    handle(body, 'post');
    res.writeHead(200, { 'content-type': 'text/plain' }).end('ok');
    return;
  }

  if (url.pathname === '/report' && req.method === 'GET') {
    const b64 = url.searchParams.get('b64');
    if (b64) {
      try { handle(Buffer.from(b64, 'base64').toString('utf8'), 'beacon'); } catch { /* ignore */ }
    }
    res.writeHead(200, { 'content-type': 'image/gif' });
    res.end(Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64'));
    return;
  }

  if (url.pathname === '/cmd' && req.method === 'POST') {
    const body = await readBody(req);
    let spec;
    try { spec = JSON.parse(body || '{}'); } catch { return json(res, 400, { ok: false, error: 'bad json' }); }
    const job = enqueue(spec);
    console.log(`[cmd] #${job.id} → ${job.target}: ${job.cmd} ${trunc(job.args, 200)}`);
    return json(res, 200, { ok: true, job });
  }

  if (url.pathname === '/poll') {
    const from = url.searchParams.get('from') || 'any';
    const job = takeFor(from);
    if (!job) { res.writeHead(204).end(); return; }
    console.log(`[poll] ${from} took #${job.id} ${job.cmd}`);
    return json(res, 200, job);
  }

  if (url.pathname === '/cmds') return json(res, 200, { pending: queue });

  // 远程脚本通道：GET /script?name=verify-main.js
  // 用于把较长的调试代码从本地文件送进主世界（避免多层 JSON 转义）
  if (url.pathname === '/script') {
    const name = path.basename(url.searchParams.get('name') || '');
    if (!name) return json(res, 400, { ok: false, error: 'name required' });
    for (const dir of [path.join(here, 'm0'), here]) {
      const file = path.join(dir, name);
      if (!fs.existsSync(file)) continue;
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
      res.end(fs.readFileSync(file));
      return;
    }
    return json(res, 404, { ok: false, error: 'not found: ' + name });
  }

  if (url.pathname === '/health') return json(res, 200, { ok: true, jsonlPath, pending: queue.length });

  res.writeHead(404).end('nope');
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`sink listening on http://127.0.0.1:${PORT}  →  ${jsonlPath}`);
});
