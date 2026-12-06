# probe —— 本机调试工具链

这组工具用来在**真实宿主进程**里取证：宿主是 Electron 应用，插件跑在它的渲染进程里，没有 DevTools 可用，所以通过一个本地 HTTP 服务把命令送进去、把结果取回来。

| 文件 | 作用 |
|---|---|
| `sink.mjs` | 本地服务（默认 `127.0.0.1:8799`）：`POST /report` 收结果、`POST /cmd` 下发命令、`GET /poll?from=` 取结果、`GET /health`。结果同时落盘到 `probe/out/reports.jsonl` |
| `send.mjs` | 命令行客户端：`node probe/send.mjs probe/task/<任务>.json [--timeout 90]`，发命令并轮询结果 |
| `shot.ps1` | 抓宿主窗口截图：`powershell -File probe/shot.ps1 -Out probe/out/x.png`（默认按 1.75 缩放抓取） |
| `focus.ps1` | 把宿主窗口提到前台。Chromium 判定窗口被遮挡时会节流 `requestAnimationFrame`，测帧率/频谱前必须先跑 |
| `cli.ps1` | 早期命令行入口（PowerShell 转 JSON），已被 `send.mjs` 取代，保留作参考 |
| `make-font-task.mjs` | 把本地字体文件 base64 后拼成任务文件，用于验证字体上传路径 |
| `mineradio-serve.mjs` | 本地静态服务，供 sonic-workshop 预设的桥页面调试用 |

任务文件格式：

```json
{ "cmd": "mainEval", "args": { "code": "return { ok: true };" } }
```

`mainEval` 在宿主页面的**主世界**求值，能拿到 `electronAPI`、宿主的 `<audio>`、插件挂出的 `window.__moelyricsPort`。这组工具需要配合一个装载了对应内容脚本的调试扩展（不在本仓库内）。`probe/out/` 与 `probe/m0/`、`probe/task/` 不进仓库：前者是产物，后两者是当次会话的一次性脚本。
