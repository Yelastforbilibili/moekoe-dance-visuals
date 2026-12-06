# 总验收

> 这份文档只做一件事：把分散在 `docs/08`–`docs/17` 的验收结论收成一张可核对的清单，每行都指向证据（文档 / 读数 / 截图）。
> 环境：Windows 10/11 + MoeKoe Music 1.7.x + 903×756 CSS px / DPR 1.75 / 120Hz / Intel Arc A750。

## 0. 一句话结论

**Mineradio 的 3D 歌词舞台与右侧视觉控制台已移植进 MoeKoe 全屏歌词页并逐期验收**：13/13 预设可出图、6/6 页签可点、111 滑条 + 34 开关全部落真节点、离线整曲节拍与实时频谱双路可用、字体与设置持久化闭环、启动预算 107.7–126.2 ms（预算 250 ms）。

## 1. 分期清单

| 期 | 判据 | 结果 | 证据 |
|---|---|---|---|
| **P0 骨架** | overlay 挂载、canvas 创建、零错误 | ✅ `mountCount 1`、`canvas 1`、`errs 0` | `docs/08` |
| **P1 舞台核心** | 背景 / 封面点阵 / 3D 歌词 / 风格档 / 相机 / 交互 | ✅ 暗场 + 33,489 点阵 + 逐字擦除 + 6 档风格 + 轨道相机 + 拖拽/滚轮 | `docs/09` §1–§4 |
| **P2 数据层** | 队列、译文、切歌清理 | ✅ `MusicQueue` 97 首整队进移植层；译文按 `line.translation` 出行；切歌清旧词 | `docs/13` |
| **P3 音频桥** | 真频谱驱动舞台 | ✅ `sourceKind:"media-element"`、`bands {bass .801, mid .623, treble .47}`、`fov 45→44.56` | `docs/09` §2.1 |
| **P3 离线节拍** | 整曲分析 → 相机 | ✅ `tempoSource:"music-tempo"`、150 visualBeats / 271 kicks / 287 cameraBeats、`punch` 峰值 0.600、5.1 s | `docs/12` |
| **P4 面板** | 右侧唤出 + 六页签 + 13 预设 | ✅ 右下角热区 → FAB → 面板；`home/interface/lyrics/motion/shelf/system` 全可点；13/13 预设出图 | `docs/10` · `docs/11` |
| **P5 回归** | 控件真实性 / 长跑 / 内存 / 层序 | ✅ 替身 13→2、开关 23→34、inline 监听 162；242 s + 290 s 长跑 `fps 88–120`、JS heap 恒定 26 MB | `docs/14` |
| **D11 字体** | 内置 + 上传 | ✅ 12 内置字体切换生效；上传 27,724 B TTF → toast「歌词字体已上传」+ `document.fonts` loaded；失败分支原版文案 | `docs/15` |
| **持久化** | 设置重启不丢 | ✅ 预设/歌词大小/字体三项写入 → 强杀重启原样恢复 | `docs/16` |
| **用户存档** | 存/读/删/分享 | ✅ 新建 · 保存 · 应用 · 删除 · 复制 MR2 码（54 字符，系统剪贴板往返）· 导入短码 · 重命名（行内编辑）· JSON 导出/导入 | `docs/16` §5 |
| **启动预算** | 首帧 ≤ 250 ms | ✅ 解析+执行 63.2–85.5 ms、挂载→首帧 26.1–44.5 ms、合计 107.7–126.2 ms | `docs/17` |

## 2. 舞台可见元素（`docs/06` §1 的 52 条）

逐条对照表的结论：

- **已生效**：背景星海 1400 点、封面模糊底（`#album-bg`，`blur(120px) brightness(.18) saturate(1.5)`）、封面点阵 33,489、逐字擦除、描边可读性、每行辉光、上下文行衰减、当前行阳光 `uSolar`、sweep/shimmer、glitch 切片与色差、每行星尘 132、歌词星海 420、骷髅点阵 52,416、相机轨道 + 滚轮 + 双击回正、电影镜头漂移、`lyricCameraLock`、译文行、进出场动画。
- **默认关闭但可开**：浮空粒子层（1300）、粒子溢光 `bloom`、轮廓高亮 `edge`、歌词光粒、背景星河、歌词上下浮动、暂停保留歌词。
- **按原版即为关闭**：`uSolar` 只打当前行、跑道行只建 primary 层（`14-stage-lyrics-rendering.js:1234` 注释原文）。
- **死代码 / 排除项**：太阳精灵与辉光精灵从不创建（`rowLayersActive` 恒真）、背面封面层、界面页玻璃族、桌面歌词、3D 歌单架（见 `docs/06` §6）。

## 3. 关键读数（可复现）

```js
// 作用域：宿主页面 MAIN world
window.__moelyrics.snapshot()        // { state, playing, lines, fps, errs, … }
window.__moelyrics.timing()          // { launchExecMs, firstFrameMs, firstLyricsMs, … }
window.__moelyrics.diagnostics()     // 环形诊断（boot/warn/error）
window.__moelyricsPort.inspect()     // 渲染/舞台/uniforms/音频
window.__moelyricsPort.sceneAudit(9) // 逐层 renderOrder + uniforms（uSolar/uSweep/…）
window.__moelyricsPort.beatStatus()  // tempoSource / beats / punch / gridLocked
window.__moelyricsPort.assets()      // 三个 chrome-extension:// 资源地址 + 骷髅加载状态
```

最近一次实测：

| 项 | 值 |
|---|---|
| `snapshot()` | `{ state:"active", playing:true, lines:60, fps:120, errs:0 }` |
| `inspect().render` | `calls 21–23 / geometries 40–56 / textures 42–58 / programs 6 / pixelRatio 0.95` |
| `timing()` | `launchExecMs 63–86 / firstFrameMs 26–45 / firstLyricsMs 24–33` |
| 诊断环 | 只含预期条目（`port.vendor`、`main.assets`、`session.mount`、`session.stage`、`session.inline`、`session.audio`、`session.reapply`），无 error |

## 4. 构建与交付

| 产物 | 体积 | 说明 |
|---|---|---|
| `dist/content-port.js` | 2,621.2 KB（gzip 613.5 KB） | 62 模块逐字拼接，**必须 sloppy mode** |
| `dist/content-main.js` | ≈216 KB（gzip 44 KB） | 我们的控制器 |
| `dist/content-isolated.js` | ≈5 KB | 扩展自检 + 资源地址桥 |
| `dist/assets` + `dist/vendor` | ≈2.3 MB | 骷髅点云、music-tempo、Sonic Workshop 桥 |
| `wudong-visuals-0.1.0.zip` | **1.93 MB / 13 条目** | 发布包（manifest 在根、无 sourcemap、附 LICENSE/NOTICE/README） |

安装步骤见 [`README.md`](../README.md)；许可与上游来源见 [`NOTICE.md`](../NOTICE.md) 与 [`LICENSE`](../LICENSE)（**GPL-3.0-only**，与上游 Mineradio 一致）。

## 5. 证据截图

| 截图 | 内容 |
|---|---|
| `probe/out/p5-soak-song2.png` | 音域地形预设 + 中文 3D 歌词 + 星海 |
| `probe/out/presets-sheet.png` | 13 个视觉预设 4×4 拼图 |
| `probe/out/p1-play1.png` / `p1-pause.png` | 播放 / 暂停保留歌词 |
| `probe/out/p5-toast.png` | `#toast` 提示条（字体加载失败文案） |
| `probe/out/p5-font-custom.png` | 上传字体生效 |
| `probe/out/p5-archives5.png` | 用户存档区（CSS 修好后） |
| `probe/out/p5-timing-final.png` | 启动预算现场 |

## 6. 现场观察记录

- **全新安装验证**（2026-11-29）：把 `wudong-visuals-0.1.0.zip` 解压进
  `%APPDATA%\moekoemusic\extensions\wudong-visuals\`（先把旧目录挪走）→ 重启宿主 →
  `__moelyricsVendor = {three:"128", gsap:"3.15.0", tempo:"function"}`、`errs 0`、
  `#fx-panel` 111 滑条 + 34 开关、歌词页 `state:"active"`、预设 5/0 可切、歌词页签 25 条滑条。
  **结论：发布包本身可安装可用**。
- **一次不可复现的舞台瞬态**：全新安装首次切预设时，点云一度只剩一条斜向细带（歌词正常）；同一会话内 `close-btn → album-art` 重挂后画面恢复，随后用同样的「5→0 间隔 400 ms」快速切换**无法复现**。暂判为预设过渡与首挂/控制台重建叠加的瞬态，**记录待查**（重挂可恢复）。

## 7. 仍需用户拍板

1. **903×756 小窗口歌词宽度**：A 保持原版默认（现行为）/ B 默认开 `lyricCameraLock`（镜头 6.6→4.85）/ C 让宿主歌词页默认最大化。
2. **排除项是否补功能**：界面页（背景/主题色/首页看板）、桌面歌词、3D 歌单架。

在你拍板前，一切按 `docs/06` §7 的「按推荐」执行：**A + 保持排除**。
