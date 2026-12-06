// 把测试字体的 base64 塞进一个 mainEval 任务文件，绕开命令行长度限制。
// 用法：node probe/make-font-task.mjs <字体路径> [输出文件]

import { readFile, writeFile } from 'node:fs/promises';
import { basename } from 'node:path';

const fontPath = process.argv[2] || 'C:/Windows/Fonts/marlett.ttf';
const out = process.argv[3] || 'probe/out/task-font.json';

const bytes = await readFile(fontPath);
const b64 = bytes.toString('base64');
const name = basename(fontPath);

const code = `
function wait(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
var b64 = ${JSON.stringify(b64)};
var bin = atob(b64);
var bytes = new Uint8Array(bin.length);
for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
var file = new File([bytes], ${JSON.stringify(name)}, { type: "font/ttf" });
var input = document.getElementById("lyric-font-input");
var dt = new DataTransfer();
dt.items.add(file);
input.files = dt.files;
var beforeKeys = Object.keys(localStorage).filter(function (k) { return /mineradio/i.test(k); });
input.dispatchEvent(new Event("change", { bubbles: true }));
await wait(4500);
var toast = document.getElementById("toast");
var afterKeys = Object.keys(localStorage).filter(function (k) { return /mineradio/i.test(k); });
var btns = document.querySelectorAll("#lyric-font-grid button");
var activeKey = null;
var labels = [];
for (var j = 0; j < btns.length; j++) {
  if (btns[j].className.indexOf("active") >= 0) activeKey = btns[j].getAttribute("data-font");
  labels.push((btns[j].textContent || "").trim().slice(0, 14));
}
var i2 = window.__moelyricsPort.inspect();
var customKey = afterKeys.filter(function (k) { return /font/i.test(k); });
return {
  fontBytes: bytes.length,
  toast: toast ? toast.textContent : null,
  addedKeys: afterKeys.filter(function (k) { return beforeKeys.indexOf(k) < 0; }),
  fontKeys: customKey,
  activeKey: activeKey,
  labels: labels,
  render: { calls: i2.render.calls, geo: i2.render.geometries, tex: i2.render.textures }
};
`;

await writeFile(out, JSON.stringify({ cmd: 'mainEval', args: { code } }), 'utf8');
console.log(`[task] ${name} ${(bytes.length / 1024).toFixed(1)} KB → ${out} (${(JSON.stringify({ code }).length / 1024).toFixed(1)} KB)`);
