# 架构设计（v1.0 · 关键决策已确认；§4 / §13.4 已按 M0 实测修正）

> 目标：作为 **MoeKoe Music 的 MV3 插件**，在其**歌词页**（`PlayerControl.vue` 的 `.lyrics-bg` 浮层）上实现 Mineradio 式的电影级歌词渲染：跟随节拍的辉光、卡点节奏、镜头推移、逐字擦除。
> 前置事实见 01-调研结论.md。本文档不写代码，只定**边界、职责、数据流、生命周期、验证路径**，确认后才进入骨架。
>
> ⚠️ **M0 实测（见 03-M0实测结论.md）推翻了本文三处假设，已就地修正**：
> ① 主时钟不能用 DOM（滞后 140~280ms）→ 改用 MAIN world 捕获的 `Audio.currentTime`；
> ② 歌词不必从 DOM 抓 → KRC 一次性拿全（文本/行时/字时/翻译）；
> ③ 播放态有 `audio.paused` → "进度停滞"启发式降级为兜底。

---

## 1. 设计主线

宿主给我们的三个硬约束，决定了整个架构：

1. **时间只有 5Hz**（`.progress`/`localStorage.player_progress` 200ms 一次），且 `<audio>` 不在 DOM、没有 postMessage 通道 → **必须自建时钟**：5Hz 采样 + 本地单调外推 + 观测时重同步。
2. **逐字时间戳不在 DOM 里** → **必须自建歌词时间模型**：优先由主世界探针用官方 `kugouapi` 自取时间表；拿不到时降级为「DOM 观测反推 + 缓存收敛」。
3. **宿主的 `.char` 高亮自带 600ms CSS 过渡、只有 5Hz** → **我们的渲染绝不复用宿主节点**，全部画在自己的覆盖层里，自己跑 60fps。

由此得到一条清晰的因果链：

```
自建时钟 ──▶ 帧状态(position/progress) ──▶ 自建图层(60fps)
    ▲                                         ▲
    │ 5Hz 观测(进度/行/字/播放态)              │ 节奏事件(卡点)
    └──────── 宿主 DOM & localStorage          └─ 歌词时间轴 + 高潮点
```

## 2. 运行时上下文模型

```
┌───────────────────────────── 宿主页面（file://，非我们所有） ─────────────────────────────┐
│  Vue App（PlayerControl.vue 等）                                                          │
│                                                                                           │
│  ┌── 隔离世界 content script【主体，我们 90% 的代码】────────────────────────────┐        │
│  │  • 只读宿主 DOM / localStorage（`host-reader` 单点适配层）                    │        │
│  │  • 自建时钟、歌词模型、节奏模型、设置                                      │        │
│  │  • 渲染覆盖层：Shadow DOM 挂在 document.body 末尾（唯一写操作）            │        │
│  └───────────────────────────────────────────────────────────────────────────────┘        │
│           ▲ 单向数据（JSON 字符串经 CustomEvent）                                         │
│  ┌── 主世界 content script【可选探针，只在需要精度时启用】─────────────────────┐          │
│  │  • document_start：捕获宿主 media 实例（可选，用于频谱）                    │          │
│  │  • 用 window.kugouapi.request 自取精确歌词时间表（无需权限）              │          │
│  │  • 只读、只上报；不渲染、不碰宿主节点                                     │          │
│  └───────────────────────────────────────────────────────────────────────────────┘        │
└───────────────────────────────────────────────────────────────────────────────────────────┘
        ▲ chrome.storage.local（设置，跨窗口同步）      ▲ chrome.runtime 消息
┌───────┴──────────────┐                    ┌──────────┴────────────────┐
│ background SW        │                    │ popup（设置面板）          │
│ 首装默认设置/迁移/自检 │                    │ 风格/强度/模块开关         │
└──────────────────────┘                    └───────────────────────────┘
```

**上下文职责铁律**

| 上下文 | 只做 | 绝不做 |
| --- | --- | --- |
| 隔离世界 content script | 读宿主状态、自建时钟与模型、渲染覆盖层、设置订阅 | 修改宿主节点/样式/事件、访问 `kugouapi` |
| 主世界探针 | 只读采集（精确歌词时间表、可选媒体电平）→ 上报 | 渲染、改宿主状态、注册会影响宿主的 hook 后不还原 |
| background SW | 首装默认值、设置迁移、上下文失效清理 | 任何 DOM 相关逻辑 |
| popup | 读写 `chrome.storage.local`、预览参数 | 直接操作宿主页面 |

**跨世界通道**：`CustomEvent.detail` 跨世界会丢对象，因此统一 `JSON.stringify` 后放 `detail`，或用 `data-*` 属性 + 空事件唤醒；带 `schemaVersion` 字段，解析失败静默丢弃（不吞异常：记一次计数日志）。

## 3. 目录结构与依赖方向

```
MoeMoeMusicPlugin/
├─ docs/                         架构与调研文档
├─ src/
│  ├─ manifest.json
│  ├─ shared/                    ★ 零依赖工具层
│  │  ├─ types.ts                 全部跨模块类型（LyricLine/FrameState/...）
│  │  ├─ constants.ts             选择器表、存储键、阈值、默认参数（唯一魔法数字出处）
│  │  ├─ result.ts                Result<T,E> + safeRun（不吞异常的统一出口）
│  │  ├─ logger.ts                带前缀/分级/静默开关
│  │  ├─ disposable.ts            Disposable/DisposableBag（零泄漏的地基）
│  │  ├─ emitter.ts               类型安全事件总线
│  │  └─ raf-loop.ts              单 rAF 驱动 + FPS 门控 + visibility 暂停
│  ├─ host/                      ★ 宿主适配层（宿主升级只改这里）
│  │  ├─ host-watcher.ts          歌词页在场检测 / 显示模式 / 行切换 / 字高亮 观测
│  │  ├─ host-reader.ts           只读快照：行文本、进度%、时长、歌曲信息、climax、主题色
│  │  └─ selectors.ts             全部 A 级选择器（带降级与存在性校验）
│  ├─ core/                      ★ 领域模型（纯逻辑，零 DOM 依赖，可单测）
│  │  ├─ clock.ts                 5Hz 采样 → 外推 → 偏移中值滤波 → getPositionMs()
│  │  ├─ lyrics-model.ts          行/字模型 + 显示文本 + 逐字进度插值
│  │  ├─ lyric-cache.ts           按 songHash 缓存时间表（LRU），二次播放即精确
│  │  ├─ rhythm.ts                歌词时间轴 → 节奏事件（行/字/句末/climax）
│  │  ├─ palette.ts               封面色 → 配色令牌（Canvas2D 离屏采样）
│  │  └─ settings/                schema + 校验 + 默认值 + 迁移 + 版本号
│  ├─ render/                    ★ 渲染（与数据解耦）
│  │  ├─ backend.ts               RenderBackend 契约（mount/update/resize/dispose）
│  │  ├─ overlay-root.ts          Shadow DOM 宿主（挂载/卸载/尺寸/指针分区）
│  │  ├─ gl/                     默认后端：Three.js 场景
│  │  │  ├─ stage.ts              渲染器/场景/正交相机/尺寸/DPR/上下文丢失恢复
│  │  │  ├─ lyric-mesh.ts         逐行网格：文字遮罩纹理 + 片元擦除 + 加法辉光
│  │  │  ├─ text-baker.ts         文字 → alpha 遮罩/辉光纹理（离屏 Canvas2D，一次性）
│  │  │  ├─ atmosphere.ts         背景氛围（封面模糊/暗场渐变/颗粒/暗角）
│  │  │  ├─ camera.ts             ADSR 相机事件编排（由 Q3 节奏事件驱动）
│  │  │  └─ shaders/              自有 GLSL（禁抄 Mineradio，只复现算法思想）
│  │  └─ css.ts                   兜底后端：WebGL 不可用时退化为 DOM+CSS
│  ├─ features/                  ★ 效果装配（可开关、可降级）
│  │  ├─ registry.ts              模块注册表 + 依赖关系 + 降级策略
│  │  └─ presets.ts               风格预设（参数覆盖表）
│  ├─ content/                   ★ 入口（唯一允许触碰宿主的地方）
│  │  ├─ index.ts                 注册与生命周期驱动（状态机）
│  │  ├─ session.ts               一次「歌词页会话」的资源容器（DisposableBag）
│  │  └─ error-guard.ts           帧内/异步统一错误处理与降级
│  ├─ probe/                     ★ 主世界（可选）
│  │  ├─ index.ts                 document_start 采集
│  │  └─ channel.ts               跨世界单向数据契约
│  ├─ background/index.ts
│  └─ popup/                     index.html / main.ts / style.css
├─ build/build.mjs               esbuild（4 个入口 → IIFE）
├─ tsconfig.json / package.json
└─ dist/                         构建产物（= 可直接放进插件目录的文件夹）
```

**依赖方向（严格单向，禁止反向 import）**

```
shared ← core ← render/features ← content
shared ← host ← content
shared ← probe / background / popup（三者互不依赖）
```

`core` 与 `render` 里**不许出现 `document` / `window` / 宿主选择器**——它们只吃 `FrameState`，这既是可测试性，也是「将来加壁纸引擎不动主逻辑」的保证。

## 4. 数据流（一帧 · M0 修正版）

```
① 探针（MAIN world，低频推送 / 按需拉取）      ② 模型（事件驱动）              ③ 装配（每帧）       ④ 绘制（每帧）
Audio.currentTime / paused / duration ────▶ clock.ts（外推+纠偏）          buildFrameState()   backend.update()
KRC 文本（行时+字时+翻译）──────────────▶ lyrics-model.sync()  ──▶  {positionMs, line,  ──▶ layers.update()
AnalyserNode 频段能量（可选）──────────▶ rhythm.rebuild()            nextLine, beat,       (只写 transform/
宿主 .lyrics-bg 存在性 ─────────────────▶ lifecycle 挂载/卸载          palette, playing}      opacity/filter)
宿主 .climax-point / --primary-color ──▶ palette.extract()
```

时钟纪律（硬性）：

- `Audio.currentTime` 是**唯一真值**，每帧读一次成本可忽略；`timeupdate`（宿主 5Hz 触发）与外推时钟都只用于**探针失联时的兜底**。
- 外推只允许在**探针最后一帧之后**的短窗口内使用（`positionMs = lastTruth + (now - lastTruthAt)`），一旦拿到新真值立即硬对齐，不做插值追赶。
- `document.hidden` 或 `visibilitychange` 隐藏→可见时，立刻重拉一次真值再恢复渲染。

帧状态契约（公共类型，禁 any）：

```ts
interface FrameState {
  positionMs: number;          // 来自 Audio.currentTime（探针失联时才是外推值）
  durationMs: number;          // 来自 Audio.duration
  playing: boolean;            // 来自 audio.paused
  line: LineFrame | null;      // 当前行：文本、字级进度(0..1)、擦除位置
  nextLine: LineFrame | null;  // 用于入场/退场编排
  beat: BeatFrame;              // 最近事件、能量包络、距今毫秒
  palette: PaletteTokens;       // 主色/次色/高亮/辉光
  viewport: { width: number; height: number; dpr: number };
}
```

## 5. 生命周期状态机（对应「注册→初始化→启用→禁用→卸载→销毁」）

```
        ┌──────────────────────────── IDLE（已注册）────────────────────────────┐
        │ 成本：1 个 MutationObserver + 1 个 1s 兜底 interval + 1 个 storage 订阅 │
        │ 无 rAF、无 DOM 节点、无帧循环                                          │
        └───────────────┬───────────────────────────────────────────────────────┘
   检测到 .lyrics-bg    │                                    ▲ 会话结束(300ms 确认)
                        ▼                                    │
                   MOUNTING ──────────────────────────▶ ACTIVE ◀──── SUSPENDED
                 （读设置/建 Shadow DOM/   （60fps 帧循环）  ▲        （document.hidden，
                   首次采样/建模型）                        │          停 rAF 保留 DOM）
                        │                                    │
                        └── 失败 ≥N 次 ──▶ FAILED（卸载会话，只留 IDLE 监听）
                                                             
  IDLE/ACTIVE 任意阶段：设置里 disabled → 卸载会话回 IDLE
  chrome.runtime?.id 访问抛错 → DESTROYED（终态，静默清理，不再重试）
```

**各阶段资源清单（DisposableBag 逐项登记，`dispose()` 逆序执行）**

| 资源 | IDLE | ACTIVE | 销毁动作 |
| --- | --- | --- | --- |
| MutationObserver（`.lyrics-bg`） | ✅ | ✅ | `disconnect()` |
| 兜底 interval（1s） | ✅ | ✅ | `clearInterval()` |
| `chrome.storage.onChanged` 订阅 | ✅ | ✅ | `removeListener()` |
| 会话 rAF | ❌ | ✅ | `cancelAnimationFrame()` |
| Shadow DOM 容器 | ❌ | ✅ | `remove()` |
| ResizeObserver / 宿主 resize 监听 | ❌ | ✅ | 断开/移除 |
| 探针通道（CustomEvent 订阅） | ❌ | ✅ | `removeEventListener()` |
| 离屏 canvas / 图像缓存 / 模型缓存 | ❌ | ✅ | 释放引用、`width=height=0` |
| 播放态轮询 | ❌ | ✅ | 清除 |
| 日志节流表 / 帧内计时 | ✅ | ✅ | 清空 |

**幂等与竞态**：`mount()`/`unmount()` 幂等；所有异步操作带 `AbortController`；卸载时先 `abort` 再清 DOM；`hostLost` 需 300ms 确认（避开宿主关闭动画的 300ms 残留）。

**「被禁用/卸载」感知**：宿主不推事件，因此 `IDLE` 期每 2s 轻量自检一次（访问 `chrome.runtime?.id`），失效即进入 `DESTROYED` 并清理。这是唯一可靠的方案。

## 6. 错误隔离

- **不装全局 error handler**（会掩盖宿主异常）。统一出口 `safeRun()`：返回 `Result`，失败即「记录一次（同 key 节流）+ 上报降级计数」，**绝不静默吞掉**。
- 帧循环内 `try/catch`：连续 5 帧异常 → 降到 30fps；连续 30 帧 → 关闭装饰层（辉光/粒子）保留文字；再连续 60 帧 → 卸载会话回 IDLE，并弹一条自有提示（不碰宿主 UI）。
- 所有 `await` 都有 `.catch` 落点；探针数据解析失败按「无数据」处理并计数。
- **探针 hook 必须可还原**：`document_start` 的包装在卸载时恢复原函数（`DisposableBag` 里登记）。
- 我们的异常**不会**打断宿主 Vue（隔离世界独立堆），但会污染 console → 全部走 `logger`（可关闭、可 dump）。

## 7. 性能预算

| 项 | 预算 |
| --- | --- |
| 帧循环 | 单 rAF；目标 60fps，可配 30fps；`document.hidden` 立即停 |
| 每帧写操作 | 只写 `transform` / `opacity` / `filter` / CSS 变量；不读写 layout 属性 |
| 观测成本 | MutationObserver 回调只做批处理 diff（microtask 一次），不做逐条 DOM 查询 |
| 文字烘焙 | DOM 后端不烘焙；Canvas 后端每行只烘焙一次（换字号/换歌才重做） |
| 内存 | 歌词缓存 LRU 8 首、每首 ≤ 256KB；离屏 canvas ≤ 2 个视口大小 |
| IDLE 期 | 0 帧循环、0 节点；仅 1 个 observer + 1 个 1s timer |
| DPR | Canvas 后端 DPR 上限 1.5，可配 |

## 8. 可扩展点（为将来的壁纸引擎预留）

| 扩展点 | 契约 | 现有实现 | 将来 |
| --- | --- | --- | --- |
| 背景源 | `BackgroundSource { attach(host), update(frame), dispose() }` | `CoverArtBackground`（读宿主封面）、`SolidBackground` | 壁纸引擎背景 |
| 渲染后端 | `RenderBackend { mount(host,ctx), update(frame), resize(vp), dispose() }` | `webgl`（Three.js，**默认**）、`css`（兜底） | 用户可切换后端 |
| 配色源 | `PaletteSource { extract(frame): PaletteTokens }` | 封面色提取（Canvas2D）+ 主题色兜底 | 用户手动/预设 |
| 节奏源 | `RhythmSource { events(): RhythmEvent[] }` | `LyricTimelineRhythm`（行/字/句末/climax） | 音频分析（探针可用时） |
| 风格预设 | `Preset { id, name, overrides }` 纯数据 | 内置 3–5 个 | 用户自定义/导入导出 |

## 9. 交付形态

- **产物**：`dist/` 即插件目录（`manifest.json` + `content-isolated.js` + `content-main.js` + `background.js` + `popup.*` + `icons/`）。
- **manifest 要点**：`manifest_version:3`、`moekoe:true`、`plugin_id`、`minversion:"1.7.2"`、`content_scripts[0].matches:["file:///*","http://localhost:8080/*"]`、`run_at:"document_start"`（隔离世界）、第二条 `world:"MAIN"`（探针，可后续启用）、`permissions:["storage"]`、`action.default_popup`、`background.service_worker`、`icons`。
  - **不声明 `moekoe:apiMode`**（否则用户把 API 模式设成 `off` 时插件整体不加载），WS 仅作为可选增强在运行时探测。
- **构建**：`esbuild` 打 4 个入口（IIFE，content_scripts 不支持 ESM）+ `tsc --noEmit` 做类型门禁。
  - **运行时依赖只有一个：`three`**（按需 import + tree-shaking，禁全量引入；bundle 预算：主 content 脚本 ≤ 600KB min，超出即视为回归）。devDependencies 仅 `typescript` + `esbuild` + `three`(类型)。
  - WebGL 上下文创建失败 / 被禁 / 上下文丢失 → 自动降级到 `css` 后端（同一份 FrameState，视觉降级但不崩、不黑屏）。
- **交付/许可**：插件自有代码可独立许可（建议 MIT 或 GPL-2.0-or-later 以兼容宿主）；**不含任何 Mineradio 代码**（GPL-3.0 与 GPL-2.0 不兼容），只复现算法思想。
- **安装调试**：构建输出到 `<repo>/plugins/extensions/<name>/`（开发目录，宿主 `isDev` 时扫描），改完在管理页点「刷新插件」。
- **提交**：本地 git，遵循「骨架 → 逐功能」的原子提交，便于将来 squash。

## 10. 分阶段计划（每阶段都有验收点）

| 阶段 | 内容 | 验收 |
| --- | --- | --- |
| **M0 探针验证** | 一个 ~80 行的一次性测试插件，验证 01 文档 §8 的 7 个未知项 | 每项给出实测结论，回填文档 |
| **M1 骨架** | 目录/构建/类型/manifest；IDLE↔ACTIVE 状态机；Shadow DOM 空覆盖层；popup 空壳；日志与错误隔离；**零视觉** | 进出歌词页时挂载/卸载干净，DevTools Memory 无残留，宿主界面无变化 |
| **M2 时钟与模型** | 时钟采样与外推、DOM 观测、歌词模型（DOM 兜底）、行/字进度 | 覆盖层上用纯文本显示「行号/字进度/position」，与宿主肉眼同步 |
| **M3 基础渲染** | 逐字擦除、行入场退场、单行/滚动两种布局 | 视觉可用，60fps |
| **M4 电影感** | 呼吸/推移/辉光/暗场/氛围层 | 静态观感通过用户验收 |
| **M5 卡点** | 节奏事件模型 + 脉冲辉光 + 强度映射 | 与音乐鼓点主观对齐 |
| **M6 精度增强** | 主世界探针（精确时间表）、缓存收敛、（可选）音频频谱 | 卡点误差可量化，降级路径依然可用 |
| **M7 设置与预设** | popup 面板、参数校验、预设、重置 | 全参数可调可存 |
| **M8 打磨** | 性能压测、边界（切歌/暂停/后台/多窗口/插件刷新）、文档 | 交付可发布 |

---

## 11. 已确认的决策（v1.0）

| # | 决策点 | 结论 | 派生要求 |
| --- | --- | --- | --- |
| Q1 | 渲染后端 | **Three.js + WebGL**（`gl/` 主后端） | 必须保留 `css` 兜底后端（WebGL 不可用/上下文丢失）；GLSL 全部自写；bundle 预算 600KB |
| Q2 | 逐字时间表 | **主世界探针 + `kugouapi` 自取** | 探针从「可选」升为**必需组件**；M0 必须先实测 `world:"MAIN"`；KRC 解析自写（规则同宿主，不复制源码） |
| Q3 | 卡点驱动 | **歌词时间轴 + 宿主 `.climax-point`** | 不做音频分析；节奏事件四级：行起点/字起点/句末停顿/climax；保留 `RhythmSource` 接口给将来 |
| Q4 | 接管方式 | **全屏接管**（不透明覆盖，不改宿主 DOM/样式） | 左侧 40% 播放区需我们重画；宿主的关闭键会被盖住 → 必须自带退出按钮 |
| Q5 | 视觉基调 | **暗场电影** | 深黑底 + 封面高斯模糊氛围 + 中央大字 + 柔光辉光 + 轻颗粒/暗角 |
| Q6 | 交互 | **歌词区交互由我们接管** | 指针分区、自管滚轮与 5s 恢复跟随、退出按钮；点击跳转受限于「拿不到媒体元素」（见 §13.3） |

由此产生的**新增风险**（必须在骨架阶段就设计好退路）：

1. **WebGL 渲染 + 宿主 GPU 状态**：宿主默认 `gpuAcceleration:"off"`（但其逻辑反写，实际未禁用硬件加速）→ WebGL 可用；仍需处理 `webglcontextlost`、以及极端情况下 `getContext` 返回 null 的降级。
2. **探针是必需项**：若 `world:"MAIN"` 在 Electron 42 下不生效（待实测），则 Q2 降级为「DOM 观测反推 + 缓存收敛」，架构必须**不依赖探针也能出画面**（只是精度降级）。
3. **全屏接管 = 我们重画整个歌词页**：左侧播放区所有信息都要有数据来源（封面 URL、歌名、歌手、时长、进度、播放态），其中「播放态」在 square 封面模式下无 DOM 标志 → 需要探针或从进度停滞启发式推断。

## 12. WebGL 渲染管线（`gl/` 后端）

### 12.1 坐标系与相机

- `PerspectiveCamera(fov=35°, near=1, far=5000)`，相机固定在 `(0,0,dist)` 看向原点，`dist = viewportHeight / (2·tan(fov/2))` → **1 个世界单位 = 1 个 CSS 像素**。排版、字号、描边全部用 CSS 像素表达，和 DOM 版口径一致，也便于对齐宿主字号设置。
- 「电影镜头」= 对整个 scene 做 `position/rotation/zoom` 编排（由节奏事件驱动的 ADSR），歌词平面始终 billboard 正对相机 → 平移/推轨/微旋转都不会让文字畸变。
- 尺寸：`renderer.setSize(vw, vh, false)` + `setPixelRatio(min(devicePixelRatio, 2))`；窗口 `resize` 走 150ms 防抖（宿主也是这个节流）。

### 12.2 图层栈（单 pass，`renderOrder`）

| order | 图层 | 实现 |
| --- | --- | --- |
| 0–9 | 背景氛围 | 全屏 quad + 封面纹理（60px+ 模糊版）+ 暗场径向渐变 |
| 20 | 暗角 / 颗粒 | 全屏 quad，片元里 `smoothstep` 暗角 + 时间抖动噪声 |
| 40 | 歌词辉光 | 预烘焙辉光纹理，`AdditiveBlending`，强度 = `base + beatPulse` |
| 50 | 歌词文字 | 逐行 Mesh + 自定义 `ShaderMaterial`（擦除/双色/边界高光） |
| 70 | 粒子 | 单个 `THREE.Points`，一次 draw call；数量随性能档位 |

### 12.3 歌词文字着色器契约（自有实现）

- 输入：`uMask`（文字 alpha 遮罩）、`uGlow`（辉光遮罩）、`uProgress`（0..1）、`uFeather`（逐字 0.03 / 行级 0.055 量级，自定）、`uTextMin/uTextMax`（**用 `measureText` 实测的文字左右边界**，避免居中留白导致前沿漂移）、`uColorSung/uColorUnsung`、`uActive`、`uTime`、`uEdgeBoost`。
- 擦除：`p = clamp((uv.x - uTextMin) / (uTextMax - uTextMin), 0, 1)`；`filled = 1.0 - smoothstep(uProgress, uProgress + uFeather, p)`；颜色 = `mix(uColorUnsung, uColorSung, filled)`；前沿高光 = 以 `|p - uProgress|` 为中心的窄带加法项。
- 缓动：**全项目只用 smoothstep**（一致性），逐字进度零延迟硬切，行级进度做轻微追赶平滑。
- 纹理烘焙（`text-baker.ts`）：Canvas2D 画白字 → alpha 遮罩；辉光 = 递增半径多级模糊叠加（半径与权重自定，**不照抄任何具体数值**）；每行上限 2048×512，LRU 30 行；换字号/换歌才重烘。

### 12.4 降级与恢复

- `webglcontextlost` → `preventDefault()` + 标记丢失 → 尝试重建一次 stage；再失败 → 切 `css` 后端（同一份 FrameState）。
- `getContext('webgl2'|'webgl')` 拿不到 → 直接 `css` 后端。
- 帧耗时监控：连续 30 帧 > 24ms → 降档（先减粒子，再降 DPR，再降目标帧率），不改变信息结构。

## 13. 覆盖层与交互接管

### 13.1 覆盖层结构

```
document.body
└─ #moekoe-lyrics-overlay   position:fixed; inset:0; z-index:2147483000; pointer-events:none
   └─ shadowRoot (open)
      ├─ canvas.stage         WebGL 画布（视觉全部在这）
      ├─ div.info-panel       左 40%：封面/歌名/歌手/进度条/时间（DOM，跟随布局）
      ├─ div.hit-lyrics       中央歌词区热区 pointer-events:auto（滚轮/点击）
      ├─ button.hit-exit      右上角退出键 pointer-events:auto（手绘 SVG）
      └─ div.hit-controls     播放/上下首按钮热区 pointer-events:auto（见 §13.2）
```

- **不改宿主任何节点与样式**：靠不透明覆盖遮蔽 `.lyrics-bg` / `.lyrics-screen`（后者带 `blur(18px)` 半透明，因此我们的底层必须不透明）。
- 宿主全局样式（`*{user-select:none}`、滚动条隐藏）由 Shadow DOM + `all: initial` 隔离。
- 指针分区：只有 `.hit-*` 三个区域吃事件，其余 `none` → 未接管区域的鼠标行为完全交给宿主原逻辑。

### 13.2 未接管的东西与「事件转发」适配器

我们的层盖住宿主后，用户仍需要：退出、播放/暂停、上一首/下一首、拖进度。但**插件拿不到 `<audio>`**（Q2 未批准音频 hook）。方案：

> **`host/host-actions.ts`：对宿主已有的官方控件派发合成事件（`element.click()` / 在 `.progress` 上派发 pointerdown+move），等价于用户自己点击，不读取也不修改任何宿主内部状态。**

- 这是唯一「驱动宿主 UI」的地方，集中在一个文件、每个动作都有 `element` 存在性校验与失败静默降级，可在设置里整体关闭（关闭后只保留退出与滚动浏览）。
- 退出按钮：`host-actions.closeLyricsPage()` → `.close-btn` 的 click（不存在则退回 `Escape` 的合成 keydown）。
- 若某动作目标元素不存在（宿主改版）→ 该动作不显示（而不是显示一个点了没用的按钮）。

### 13.3 滚轮 / 点击 / 键盘

| 输入 | 处理 |
| --- | --- |
| 滚轮（歌词区） | **我们接管**：`wheel` + `preventDefault`，按行位移滚动，300ms 缓动；5s 无操作恢复跟随（与宿主同语义）。宿主 `#lyrics-container` 的 wheel 收不到事件，不会重复处理。 |
| 点击某行 | 滚动模式下点击行 → 跳转该行时间。因无法设 `audio.currentTime`，走事件转发（点击宿主对应 `.line`，宿主自身 `@click` seek）；单行模式无宿主行可选 → 该交互不可用（点击只做"重置滚动"）。 |
| 键盘 | **完全不接管**（不注册 `keydown`）：Space/←/→/Escape 行为与原生一致；Escape 关歌词页 → `.lyrics-bg` 消失 → 我们卸载。退出按钮聚焦时自行 `stopPropagation`，避免触发宿主 Space。 |
| 鼠标是否遮挡 | 覆盖层不设 `pointer-events:auto` 的全屏层，因此不存在"挡住宿主按钮"的问题；反之宿主被盖住的按钮由我们的 `.hit-*` 热区替代。 |

### 13.4 播放态判定（M0 修正：直接读 audio.paused）

① **`Audio.paused` / `Audio.duration` / `Audio.currentTime`**（MAIN world 探针直接给出真值）→ ② 播放中切歌由 `Audio.src` 变化触发（探针上报，1s 兜底比对 `current_song.hash`）→ ③ 探针失联时才退回"进度停滞 >400ms 判暂停"的启发式，且需防抖（避免 seek/卡顿误判）。
探针失联本身是一等状态：进 `SUSPENDED`，保留 DOM 与已烘纹理，2s 重试；连续 30s 失联 → 卸载会话回 `IDLE`。
DOM 时钟（`.progress` 宽度 / `player_progress`）实测滞后 140~280ms，**只作看门狗，永不作为渲染时间源**。

## 14. M0 探针验证清单（动工前必须实测）

**状态：已执行完毕，结论见 03-M0实测结论.md（5 项通过、2 项由设计兜底）。** 原始清单保留如下，作为探针覆盖度的记录：

用一次性探针插件（打完即弃，不进入正式产物）验证：

1. `content_scripts` 的 `world:"MAIN"` 在 Electron 42 真实生效（主世界能读到 `window.kugouapi`）。
2. 主世界 `kugouapi.request('/search/lyric', {params:{hash}})` → `kugouapi.request('/lyric', {params:{id, accesskey, fmt:'krc', decode:true}})` 能拿到 KRC 明文。
3. 探针 → 隔离世界的跨世界通道可行（`CustomEvent` + JSON 字符串）。
4. WebGL 在宿主页面里可用（`getContext` 成功、`renderer.info` 正常、GPU 是否软件渲染）。
5. 时间采样精度：`.progress` 宽度量化误差、`localStorage.player_progress` 与真实 `currentTime` 的偏差分布 → 决定 `clock.ts` 的滤波窗口。
6. 多窗口行为：桌面歌词窗口里我们的 content script 是否运行、是否会误挂载（应因无 `.lyrics-bg` 而不挂载）。
7. 「刷新插件」后旧 content script 是否残留（决定自检清理的紧迫性）。

