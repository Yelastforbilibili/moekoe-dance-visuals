# 舞动视觉 · MoeKoe Dance Visuals

MoeKoe Music 的第三方插件：把 **Mineradio 2.2.0** 的 3D 歌词舞台与视觉控制台移植进宿主的**全屏歌词页**。

> A third-party plugin for MoeKoe Music. It ports Mineradio's 3D lyrics stage and visual console into MoeKoe's full-screen lyrics page. Not affiliated with the MoeKoe Music or Mineradio authors. Licensed under GPL-3.0-only.

## 声明

- 本项目是 MoeKoe Music 的**第三方插件**，与 MoeKoe Music 官方无隶属、无背书关系；宿主本体不在本仓库内。
- 歌词舞台、视觉控制台、粒子预设与音频分析逻辑移植自 **Mineradio 2.2.0**（GPL-3.0-only），`vendor/mineradio/` 下的 62 个模块为上游文件的逐字副本，仅保留 3 处构建期补丁。
- 本仓库整体以 **GPL-3.0-only** 发布，见 [`LICENSE`](LICENSE) 与 [`NOTICE.md`](NOTICE.md)。
- 曲库、登录、会员、音源全部由宿主提供，本插件不含任何音源或账号逻辑。

## 功能

| 能力 | 说明 |
|---|---|
| 3D 歌词舞台 | 逐字擦除、描边可读性层、每行辉光、上下文行衰减、当前行阳光 |
| 13 种粒子预设 | emily 专辑封面 / 月蚀圣环 / 雨幕霓虹 / 折光蝶群 / 深海绽放 / 安魂（骷髅点云）/ 音域回响 Sonic-Topography / 音域回响 Wallpaper Engine / 星河 / 唱片 / 星球 / 滚筒 / 虚空 |
| 视觉控制台 | 右下角热区唤出 FAB，鼠标悬停展开面板，移开 170 ms 收起 |
| 歌词外观 | 字号 / 行距 / 字重 / 字间距、6 档动画风格、故障族 5 参数、上下句清晰度与间距、边缘渐隐、译文行 |
| 字体 | 12 个内置字体 + 上传自定义字体（ttf / otf / woff / woff2，≤ 3.6 MB） |
| 节拍 | 离线整曲分析（四段带通 + music-tempo 网格锁）驱动镜头与辉光；无法分析时退回实时频谱 |
| 配色 | 18 个歌词色预设 / 从封面取色 / 亮底避光 |
| 存档 | 设置自动持久化；用户存档槽（新建 / 保存 / 应用 / 重命名 / 删除）+ MR2 分享码 + JSON 导入导出 |
| 原版控制台设置 | 宿主歌词页左侧那块（封面 / 进度 / 操作条）可调透明度、DIY 拖动与四角等比缩放、独立重置位置与大小，并含插件总开关 |

## 界面

插件只在**全屏歌词页**工作，宿主主界面与桌面歌词不受影响。

| 位置 | 入口 | 面板 |
|---|---|---|
| 舞台 | 点播放栏左侧封面进入全屏歌词页 | — |
| 视觉控制台 | 右下角 126 × 158 热区 → 出现 FAB | 悬停展开，294 px 宽，6 个页签 |
| 控制台设置 | 屏幕右侧中部，鼠标移入展开 | 总开关、透明度、DIY、重置位置、重置大小 |

## 使用

1. 安装插件（见下节），回到宿主「设置 → 插件」后**重启 MoeKoe Music**。
2. 点播放栏左侧封面进入全屏歌词页，舞台随即接管画面。
3. 鼠标移到右下角唤出视觉控制台，选预设或调滑条；改动自动保存。
4. 想挪开挡住歌词的左栏：在控制台设置里点「开始 DIY」，拖动虚线框移动、拖四角等比缩放，完成后「结束 DIY」；位置与缩放跨重启保留，「重置位置」「重置大小」分别复位。
5. 想临时回到宿主原版歌词页：控制台设置里关闭「插件总开关」。此时宿主歌词、宿主那 5 项设置面板、宿主背景全部回来，插件只留一个可点的小把手用于再次打开。

### 安装

需要 MoeKoe Music **≥ 1.7.2**（见 `src/manifest.json` 的 `minversion`）。

- **zip 安装**：宿主「设置 → 插件」→ 安装插件，选 `wudong-visuals-<版本>.zip`（包内第一级目录即插件目录）。
- **手动安装**：把 `dist/` 内容复制成 `%APPDATA%\moekoemusic\extensions\wudong-visuals\`，回到设置页点「刷新插件」。
- **改完代码后必须重启宿主**：`location.reload()` 不会重新注入内容脚本。

## 设置

视觉控制台按页签组织（共 29 组、111 条滑条 + 34 个开关）：

| 页签 | 内容 |
|---|---|
| 常用 | 13 张预设卡、用户存档、复位 |
| 界面 | 舞台底色与配色、玻璃面板参数 |
| 歌词 | 显示与翻译、颜色与光效、字体与排版、动效 |
| 动效 | 基础动效、粒子、音域地形、音域音频、音域方块 |
| 系统 | 性能、内存 |

界面、歌单架与部分系统分组的控件对应未实现或被排除的子系统，本版本**隐藏**而非删除（`data-mr-inert="1"` 标记），后续实现时取消标记即可恢复。

设置存放位置：

- `mineradio-*` 前缀的 localStorage 键：舞台、面板、字体、用户存档（沿用上游键名，保证旧存档与分享码可用）。
- `moelyrics-console-v1`：控制台透明度、位移、缩放与总开关。
- 自动保存有 8–9 秒防抖：连续快速修改时，后一次写入可能覆盖前一次，间隔数秒即可。

## 系统要求

- 宿主：MoeKoe Music ≥ 1.7.2。实测环境为 Windows 上的 1.7.x。
- 浏览器内核：支持 WebGL2（舞台为 three.js r128 沙箱执行）。
- 注入范围：`file:///*` 与 `http://localhost:8080/*`（宿主 dev server），其它来源不注入。
- 建议窗口最大化；小窗口下歌词会按上游默认尺寸横向超宽。

## 已知限制

| 限制 | 条件 | 当前处理 |
|---|---|---|
| 桌面歌词、3D 歌单架、Wallpaper Engine 壁纸库 | 上游为独立子系统，本版本不移植 | 面板中对应控件隐藏，不出现无效点击 |
| 「音域回响 · Wallpaper Engine」预设 | 不读取系统里的 Wallpaper Engine 库 | 仅桥接上游自带的本地桥页面 |
| 队列级节拍预热 | 需要宿主登录态（未登录时上游接口返回 `errcode 20028`） | 只有当前曲做离线分析 |
| 小窗口歌词宽度 | 903 × 756 等窄窗口，上游默认 `lyricScale = 1` | 保持上游默认；用面板「歌词布局」缩放或最大化窗口 |
| 自定义字体上传 | 需要宿主内真实的文件选择器 | 失败分支（格式 / 体积 / 加载失败）均有提示 |
| **音乐库歌单显示** | 部分环境开启插件后「音乐库」歌单卡片可能不显示 | 见 [`docs/recent-fixes.md`](docs/recent-fixes.md)：插件不写宿主存储、不改宿主请求，已记录复现条件与排查证据 |
| 宿主大版本升级 | 宿主歌词页 DOM 或类名变更 | 移植层依赖 `.lyrics-screen` / `.left-section` 等宿主结构，可能在升级后失效 |

## 开发

```bash
npm install
node scripts/build-assets.mjs      # 面板 HTML/CSS 片段 → src/port/generated/assets.ts
node scripts/build-mineradio.mjs   # 拼接 62 个上游模块 → build/mineradio-bundle.js
node build.mjs --deploy            # esbuild 两个入口 + 写 content-port.js + 拷贝资源 + 部署
```

`scripts/build-assets.mjs` 与 `scripts/build-mineradio.mjs` 的产物是**生成文件**（`src/port/generated/assets.ts`、`build/mineradio-bundle.js`），改动 `src/port/overlay.css` 或 `src/port/epilogue.js` 之后必须先跑它们，`node build.mjs` 只负责打包与部署。只跑最后一步会静默部署旧代码。

| 目录 | 职责 |
|---|---|
| `src/content/` | 内容脚本入口、宿主会话（探针、挂载、歌词与队列桥接） |
| `src/port/` | 移植外壳：启动器、`document` 外观、缺失符号替身、移植层尾段、overlay 与宿主控制台 |
| `src/host/`、`src/core/`、`src/render/` | 宿主歌词页适配、KRC 解析与歌词模型、渲染与 HUD |
| `src/probe/` | 音频探针（挂到宿主 `<audio>` 上供移植层分析） |
| `vendor/mineradio/` | 上游 62 个模块、面板 HTML/CSS 子集、预设与随附第三方库 |
| `scripts/` | 三段构建中的前两段（资源抽取、模块拼接）与 CSS 补丁脚本 |
| `probe/` | 本机调试工具链：sink 服务、任务下发 CLI、截图脚本（不含产物） |

类型检查：`npm run typecheck`。产物体积预算：`build.mjs` 中 `SIZE_BUDGET_PROD_BYTES = 2600 * 1024`。

## 文档

| 文档 | 内容 |
|---|---|
| [`docs/architecture.md`](docs/architecture.md) | 架构设计：加载模型、宿主桥、数据流、构建形态 |
| [`docs/acceptance.md`](docs/acceptance.md) | 总验收：分期清单、52 条可见元素结论、可复现读数、证据截图 |
| [`docs/recent-fixes.md`](docs/recent-fixes.md) | 本轮修复：宿主歌词背景、未实现控件隐藏、音乐库歌单排查 |
| [`CHANGELOG.md`](CHANGELOG.md) | 版本变更记录 |

## 许可

本仓库整体 **GPL-3.0-only**（见 [`LICENSE`](LICENSE)）。上游 Mineradio 同为 GPL-3.0-only，因此本插件必须以同一协议发布。

随附第三方：three.js r128（MIT）、music-tempo（MIT）、**gsap 3.15（GreenSock Standard License，非 MIT）**、骷髅点云与 Sonic Workshop 桥（随上游 GPL-3.0）。逐条说明见 [`NOTICE.md`](NOTICE.md)。

---

[![](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)
