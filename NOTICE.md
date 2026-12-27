# NOTICE

**舞动视觉（`wudong-visuals`）** 把 **Mineradio** 的 3D 歌词舞台与右侧视觉控制台移植进 **MoeKoe Music** 的全屏歌词页。

## 上游项目

| 项目 | 版本 | 许可 | 用途 |
|---|---|---|---|
| **Mineradio**（`mineradio`） | 2.2.0 | **GPL-3.0-only** | 歌词舞台、视觉控制台、预设与音频分析逻辑的来源 |
| **MoeKoe Music** | 1.7.x | GPL-2.0 | 宿主播放器（本插件不修改宿主源码，仅作为扩展运行） |

本仓库**整体以 GPL-3.0-only 发布**（见 `LICENSE`，与上游 Mineradio 同一协议）。`src/` 下是我们自己写的控制器代码；`vendor/mineradio/` 下是上游文件的**逐字副本**，除 `scripts/build-mineradio.mjs` / `scripts/build-assets.mjs` 里登记的构建期补丁外未作修改。

## 移植内容与改动

- `vendor/mineradio/modules/`：62 个上游模块的逐字副本（含 `02-visual/*`、`07-fx/*`、`11-main-loop.js` 等），由 `vendor/mineradio/MANIFEST.json` 的 `loaderOrder` 决定拼接顺序。
- `vendor/mineradio/html/`、`vendor/mineradio/css/`：从上游 `public/index.html`（339–1102 行）与 `public/css/index.css` 抽出的面板片段与样式子集；`scripts/patch-panel-css.mjs` 会幂等补入 `user-archive` 一族规则。`scripts/build-assets.mjs` 另登记 1 处 HTML 构建期补丁（译文间距滑条 `min` 0.28 → 0.1）。
- 构建期补丁（共 12 处，逐条断言命中次数，见 `scripts/build-mineradio.mjs`）：
  1. music-tempo 的 worker 脚本地址 → 由扩展 `chrome-extension://` 地址注入；
  2. worker 的 `fetch + (0,eval)` 回退 → 改为直接注入已沙箱执行的 `MusicTempo`；
  3. 骷髅点云资源路径 → 改为扩展地址；
  4. 译文间距：默认值 0.92 → 0.28，六处下限 0.28 → 0.1（默认值、持久化/自动保存/快照 clamp、运行时 `lyricTranslationGapValue()`、存档解码、滑条绑定）；
  5. 「显示与翻译」组内加两个小节标题「歌词显示设置」「翻译显示设置」（`fxConsoleSection` 伪条目 + 渲染逻辑）。
- `src/port/prologue.js` / `stubs.js` / `epilogue.js`：宿主缺失符号的替身、`document` 外观、启动器与状态桥（我们自己的代码）。

## 随附第三方

| 资源 | 版本 | 许可 | 说明 |
|---|---|---|---|
| `three.r128.min.js` | r128 | MIT | 上游自带，沙箱内执行，不与宿主依赖冲突 |
| `gsap.min.js` | 3.15.0 | **GreenSock Standard License（非 MIT）** | 上游自带，用于面板动效；仅按上游方式原样引入 |
| `music-tempo.min.js` | 无版本号 | MIT | 离线整曲节拍分析 |
| `assets/skull-decimation-points.dat` | — | 随上游 GPL-3.0 | 骷髅预设点云（1,048,320 B；交付包里由 `.bin` 改名为 `.dat`，内容未变） |
| `vendor/sonic-workshop/` | — | 随上游 GPL-3.0 | Sonic Workshop 桥页面与构建产物 |

## 免责

- 本项目与 Mineradio、MoeKoe Music 的**官方**均无隶属或背书关系。
- 曲库、登录、会员等能力全部由宿主 MoeKoe Music 提供，本插件不内置任何音源或账号逻辑。
