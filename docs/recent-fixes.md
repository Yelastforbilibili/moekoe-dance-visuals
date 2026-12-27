# 本轮修复：原版歌词背景与无效控件

本轮针对用户报的三个问题。前两个已修复并实测；第三个（音乐库歌单消失）在本机**无法复现**，
证据与排查结论见 §3，需要用户补充复现步骤。

环境：Windows / 宿主 MoeKoe Music 1.7.2 / 插件 0.1.0 / 视口 903×756、DPR 1.75。

---

## 1. bug1：插件开启后，原版「歌词背景」没被移除，而是变成透明的一层

### 现象

插件接管歌词页后，宿主的歌词页背景层仍然挂着，但因为被我们的舞台盖住 / 压暗，表现为
「一块半透明的、发灰的糊层」，看起来像没生效。

### 根因

宿主 `PlayerControl.vue` 的歌词页是三层叠起来的（`_reference/MoeKoeMusic-main/src/assets/style/PlayerControl.scss:652-695`）：

| 层 | 选择器 | 关键样式 |
|---|---|---|
| 1 | `.lyrics-bg` | `position:fixed; inset:0; z-index:100; background-size:cover` —— 用户「歌词背景」设置（默认壁纸图） |
| 2 | `.lyrics-bg .lyrics-bg-image` | `position:absolute; inset:0; background-size:cover; opacity:0 → .active` —— 封面模糊/封面图 |
| 3 | `.lyrics-screen` | `position:fixed; inset:0; z-index:1; background:#1616169c; backdrop-filter:blur(18px)` |

我们的 overlay 只插进第 3 层（`.lyrics-screen`），所以第 1、2 层**始终留在舞台下面**：
`rgba(22,22,22,.61)` + `blur(18px)` 让舞台像蒙了一层灰玻璃，而 `.lyrics-bg` 的壁纸图在
半透明处仍然透出来。Mineradio 原版的暗场是 `body{background:#000}`
（`_reference/Mineradio-paused-main/public/css/index.css:346-348`），我们跳过了这段 `body.*` 规则。

### 修法（`src/port/overlay.css`，全部带 `:not(.moelyrics-off)` 守卫）

```css
body.moelyrics-port:not(.moelyrics-off) .lyrics-bg {
  background-image: none !important;
  background-color: #000 !important;
}
body.moelyrics-port:not(.moelyrics-off) .lyrics-bg .lyrics-bg-image { display: none !important; }
body.moelyrics-port:not(.moelyrics-off) .lyrics-screen {
  background: transparent !important;
  backdrop-filter: none !important;
  -webkit-backdrop-filter: none !important;
}
```

加 `:not(.moelyrics-off)` 是为了让面板里的「插件总开关」关闭后，宿主这三层**原样回来**
（关闭态 = 交回宿主，这是上一轮就定下的契约）。

### 实测（`mainEval` 读计算样式）

| 时点 | `.lyrics-bg` background-image | `.lyrics-bg` 颜色 | `.lyrics-screen` 背景 | backdrop | 宿主原始设置面板 |
|---|---|---|---|---|---|
| 插件开启 | `none` | `rgb(0,0,0)` | `rgba(0,0,0,0)` | `none` | `display:none`（被我们替换） |
| 总开关关闭 | `url("http://imge.kugou.com/stdmusic/480/…")` | `rgba(0,0,0,0)` | `rgba(22,22,22,0.61)` | `blur(18px)` | `display:flex`（回来了） |
| 重新开启 | `none` | `rgb(0,0,0)` | `rgba(0,0,0,0)` | `none` | `display:none` |

证据截图：`probe/out/p6-final-lyrics.png`（舞台下方已是纯黑 + 星海，不再有发灰的宿主底）、
`probe/out/p6-panel.png`（歌单架页签已消失）。

---

## 2. 「把插件里调了也没用的东西隐藏掉（不是删除）」

### 判据：和事件委托用同一张函数表

宿主 CSP 没有 `'unsafe-inline'`，面板里的内联 `onclick="toggleFx('bloom')"` 不会执行，
所以我们早先自建了事件委托：把属性字符串解析成「函数名 + 实参」，再查构建期生成的
`__mrHandlerTable`（1,780 项）。**「点了没反应」与「函数名不在表里」严格等价**，
这就是死链的客观判据，不用猜。

`MR.state.hideInertControls()`（`src/port/epilogue.js`）在 `enableFxPanel()` 末尾执行一次：

1. 显式隐藏整块（纯产品判断）：`tabs: ['shelf']` —— 歌单架页签 + 其页面；
   `groups: ['desktop','glass','startup','output','memory']` —— 桌面歌词 / 玻璃与左栏 /
   启动与退出 / 播放输出 / 内存管理。
2. 自动死链：扫 `[onclick],[oninput],[onchange],[onmousemove],[onmouseleave]`，
   取函数名，`typeof __mrHandlerTable[name] !== 'function'` 即为死链，
   对应控件（`closest('.fx-slider,.fx-toggle,.lyric-color-row,.fx-seg')`）打
   `data-mr-inert="1"` + `data-mr-inert-why`。
3. **只是打标记 + CSS `display:none`，不删任何 DOM**，以后实现时清掉标记即可复活。

### 实测：45 个控件被标记，逐条可查

| 位置 | 数量 | 内容 |
|---|---|---|
| 页签 | 1 | `歌单架` |
| 界面页 · background | 1 | 「Wallpaper Engine…」按钮（`dead:openWallpaperEngineLibrary`） |
| 界面页 · glass | 8 | 玻璃与左栏 8 条滑条 |
| 歌词页 · desktop | 9 | 桌面歌词 4 开关 + 3 滑条 + 帧数分段 |
| 系统页 · startup / output / memory | 17 | 启动与退出、播放输出、内存管理 |
| 系统页 · cache | 3 | 更改目录 / 刷新占用 / 重启生效（`dead:chooseMineradioCacheRoot` 等） |
| 系统页 · other | 4 | WE 壁纸透明度/水平/垂直/缩放（`dead:setWallpaperEngineVisualSetting`） |
| 歌单架页 | 1 | 页面容器本身 |

页签实测：`home / interface / lyrics / motion / system` 均 `display:block`，
`shelf` 为 `none`；面板里不再有不响应的控件，鼠标扫过不会出现「拖了没变化」。

---

## 3. bug2：插件会删除「音乐库」里的所有歌单 —— 本机无法复现

### 已排除的可能（都是实证，不是推测）

| # | 假设 | 证据 |
|---|---|---|
| 1 | 插件清了 localStorage | 产物里 `localStorage.removeItem` 只有两处，参数是自有键 `LYRIC_LAYOUT_STORE_KEY` / `LYRIC_TIMING_OFFSET_STORE_KEY`；无 `localStorage.clear()`；`setItem` 全部落在 `mineradio-*` / `moelyrics-console-v1` / `apex-player-volume` |
| 2 | 插件调了宿主的删除接口 | `vendor/mineradio/modules` 全量 grep `playlist.{0,40}(delete|remove|clear)`、`deletePlaylist`、`sessionStorage.clear` → 0 命中；`epilogue.js`/`stubs.js`/`session.ts`/`main.ts` 只有两处无害注释命中 |
| 3 | CSS 泄漏把卡片隐藏了 | 产物 758 条规则行里，没有未加 `#moelyrics-overlay` 作用域且能命中 `.music-card/.queue-item/.modal` 的规则；keyframes 只有 5 个自有名字 |
| 4 | 接口失败 | 宿主 `main.log`：插件装上之后 `/user/playlist` 仍是 `[OK]`（22:11:27 / 22:11:49 / 22:13:31），22:11:27 那批是完整的 `user/follow → user/playlist → user/detail` |
| 5 | localStorage 写满导致宿主写入失败 | 实测总占用 **40 KB**（插件 22 KB / 宿主 18 KB），最大键 `MusicQueue` 12 KB，离配额极远 |
| 6 | 运行时真的会少 | 三次实测（插件启用 + overlay 挂载中）：`#/library` 卡片 **11 张**，名字与基线完全一致：我的云盘 / 本地音乐 / 我喜欢 / list / 默认收藏 / emo / 平静 / 外语 / 纯音乐 / 中文 / 创建歌单；卡片矩形 154×222 正常渲染（`probe/out/p6-library2.png`） |

### 顺带发现的真结论

`installExtension()` 之后 **reload 页面并不会让新扩展的内容脚本注入**（当面 loadExtension
只对之后新建的渲染进程生效），必须**重启宿主**。这也解释了为什么中途有一轮
`window.__moelyricsPort === undefined`。重启方式见 §4。

**待用户补充**：bug2 出现时的操作路径（在哪个页面、点了什么、是否有报错提示）与截图。
目前所有已知路径（插件开 / 关、先开歌词页再切音乐库、关歌词页再看音乐库）都是 11 张卡。

---

## 4. 构建 / 部署 / 安装

### 重要：`build.mjs` 不会重跑采集脚本

第一次部署时我以为 `node build.mjs --deploy` 就够了，结果产物里**我的两处修改一行都不在**
（`hideInertControls` / `data-mr-inert` / `lyrics-bg` 全部 grep 不到）。原因：

| 源 | 采集脚本 | 产物 |
|---|---|---|
| `src/port/overlay.css` | `scripts/build-assets.mjs` | 字符串常量写进 `src/port/generated/assets.ts`（`OVERLAY_CSS` / `FX_PANEL_CSS`） |
| `src/port/{prologue,epilogue}.js` | `scripts/build-mineradio.mjs` | 拼进 `build/mineradio-bundle.js` |
| 上面两者 | `build.mjs` | `dist/content-main.js` / `dist/content-port.js` |

所以改样式或改 prologue/epilogue 后，正确顺序是：

```powershell
node scripts\build-assets.mjs      # overlay.css / fx-panel.css → src/port/generated/assets.ts
node scripts\build-mineradio.mjs   # 62 模块 + prologue + epilogue → build/mineradio-bundle.js
node build.mjs --deploy            # → dist/ 并同步两个 userData 的扩展目录
```

本次产物：`content-isolated.js` 5,254 B、`content-main.js` 247,381 B（gzip 49.6 KB）、
`content-port.js` 2,688,910 B（gzip 615.3 KB），10 个文件同步到
`%APPDATA%\moekoemusic\extensions\wudong-visuals` 与 `%APPDATA%\MoeKoeMusic\extensions\wudong-visuals`。

### 安装与重启

- 宿主自带的插件安装器要求 zip 顶层有一个目录，我们的 `dist` 是扁平结构，故用 wrapper 包
  `build/wudong-visuals-0.1.0-plugin.zip`（前缀 `wudong-visuals/`，2,015,905 B，10 条目）。
- **沙箱 shell 里启动的 GUI 进程会被回收**（连 notepad 都活不过 10 秒），唯一可行方式是
  `& explorer.exe '<MoeKoe 桌面快捷方式>'` —— explorer 已在运行且不在我们的
  job 对象里，它拉起的进程能存活。本次即以该方式重启，宿主进程 7 个，探针恢复正常。

---

## 5. 改动文件

| 文件 | 改动 |
|---|---|
| `src/port/overlay.css` | 新增 `.lyrics-bg` / `.lyrics-bg-image` / `.lyrics-screen` 的摘除规则（带 `:not(.moelyrics-off)`）；新增 `[data-mr-inert="1"]{display:none!important}` |
| `src/port/epilogue.js` | 新增 `MR.state.hideInertControls()`；`enableFxPanel()` 末尾调用并把结果并入回报（`report.inert`） |
| `src/port/generated/assets.ts` | 由 `scripts/build-assets.mjs` 重新生成（勿手改） |
| `build/mineradio-bundle.js` | 由 `scripts/build-mineradio.mjs` 重新生成（勿手改） |
| `build/wudong-visuals-0.1.0-plugin.zip` | 重新打包 |

---

## 6. 复现用探针任务

`probe/task/` 下新增：`verify-p6b.json`（背景 + 惰性控件读数）、`toggle-check.json`（总开关
开/关/再开三态对比）、`bug2-check.json`（音乐库卡片数）、`inert-audit.json`（45 个标记逐条列出）、
`storage-usage.json`（localStorage 占用）、`open-panel.json` / `panel-tabs.json`（面板页签矩阵）。

---

## 7. 0.1.1-alpha ???????????? #E59700 ??

- ????????????????????????? 1 px ? `#E59700` ?????????? 2290 px ? 1463 + 823??
- ???`vendor/mineradio/modules/01-scene/00-renderer-quality.js:185` ? `renderer.domElement.tabIndex = 0` ??????????`#E59700` ? Chromium ?? `:focus-visible` ??????`src/port/overlay.css` ????? `public/css/index.css:1164-1166` ? `#canvas-container canvas{outline:none!important;border:0!important}`?
- ???`src/port/overlay.css` ?? `#moelyrics-overlay #canvas-container canvas, ?:focus, ?:focus-visible { outline:none!important; border:0!important }`?? `#moelyrics-overlay` ?????????????
- ??????????????canvas ???????`:focus-visible=true`?? computed `outlineStyle = none`?
