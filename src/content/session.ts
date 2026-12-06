/** 会话：主世界的总装（P0 版 —— 移植层接管渲染）。
 *
 * 数据流只有一条：宿主 → 探针（真值） → 适配层 → 移植层（62 个 Mineradio 模块）。
 * 移植层负责全部视觉，本文件负责：生命周期、时间喂给、歌词/歌曲喂给、错误隔离。
 *
 * 生命周期（docs/07-实施计划.md §6）：
 *   idle --(宿主歌词页出现)--> mounted --(歌词页关闭)--> idle（资源全部保留，可再次激活）
 *   任意状态 --(dispose / 扩展失效)--> destroyed
 */
import type { LyricsLoadResult } from '../core/lyrics-source';
import { loadLyricsForHash } from '../core/lyrics-source';
import { watchLyricsPage, type LyricsPageWatcher } from '../host/lyrics-page';
import { createAdapter, createFakeAudio, type FakeAudio, type PortRuntimeState } from '../port/adapter';
import { createLauncher, type MrBridge, type PortLauncher } from '../port/launch';
import { createHostConsole, type HostConsoleHandle } from '../port/host-console';
import { createPortOverlay, type PortOverlay } from '../port/overlay';
import { installAudioProbe, type AudioProbe } from '../probe/audio-probe';
import { getExtensionAssets } from '../shared/assets';
import { HOST_STORAGE_KEYS, SELECTORS, TIMING } from '../shared/constants';
import { emitDiagnostic, errorText, onDiagnostic, safe, warn } from '../shared/diagnostics';
import type { BeatSample } from '../core/beat-runtime';
import type { HudSnapshot, LyricsDoc, SessionState, SessionTiming, SongRef } from '../shared/types';
import type { MrLine, MrLogLevel, MrLyrics, MrSong } from '../port/types';

interface SessionOptions {
  readonly doc: Document;
  readonly target: Window;
  readonly version: string;
}

const ZERO_BEAT: BeatSample = { pulse: 0, punch: 0, bass: 0, roll: 0 };
const FPS_SMOOTHING = 0.12;

function readSong(target: Window): SongRef | null {
  try {
    const raw = target.localStorage.getItem(HOST_STORAGE_KEYS.currentSong);
    if (raw === null || raw === '') return null;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return null;
    const record = parsed as Record<string, unknown>;
    const hash = typeof record['hash'] === 'string' ? record['hash'] : '';
    if (hash === '') return null;
    return {
      hash,
      name: typeof record['name'] === 'string' ? record['name'] : '',
      artist: typeof record['author'] === 'string' ? record['author'] : '',
      coverUrl: typeof record['img'] === 'string' ? record['img'] : '',
      audioUrl: typeof record['url'] === 'string' ? record['url'] : ''
    };
  } catch (error) {
    warn('session.readSong', error);
    return null;
  }
}

/** 宿主的整条播放队列（`localStorage.MusicQueue`）→ 移植层 `playQueue` 形状。
 *
 * 移植层读的字段（`beatMapSongKey` / `songCoverSrc` / 队列预热）：
 * `hash / name / artist / cover / duration(秒) / id`。
 * `timeLength` 在宿主里是**毫秒**，这里统一换成秒（移植层内部一律秒）。
 */
function readQueue(target: Window): { songs: Record<string, unknown>[]; index: number } | null {
  try {
    const raw = target.localStorage.getItem(HOST_STORAGE_KEYS.musicQueue);
    if (raw === null || raw === '') return null;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return null;
    const list = (parsed as Record<string, unknown>)['queue'];
    if (!Array.isArray(list) || list.length === 0) return null;
    const songs: Record<string, unknown>[] = [];
    for (const item of list) {
      if (typeof item !== 'object' || item === null) continue;
      const record = item as Record<string, unknown>;
      const hash = typeof record['hash'] === 'string' ? record['hash'] : '';
      if (hash === '') continue;
      const rawDuration = Number(record['timeLength'] ?? 0);
      const durationSec = rawDuration > 0 ? rawDuration / 1000 : 0;
      songs.push({
        id: record['id'] ?? hash,
        hash,
        name: typeof record['name'] === 'string' ? record['name'] : '',
        artist: typeof record['author'] === 'string' ? record['author'] : '',
        cover: typeof record['img'] === 'string' ? record['img'] : '',
        img: typeof record['img'] === 'string' ? record['img'] : '',
        duration: durationSec,
        timeLength: rawDuration
      });
    }
    if (songs.length === 0) return null;
    const current = readSong(target);
    let index = 0;
    if (current !== null) {
      const found = songs.findIndex((song) => song['hash'] === current.hash);
      if (found >= 0) index = found;
    }
    return { songs, index };
  } catch (error) {
    warn('session.readQueue', error);
    return null;
  }
}

function toPortSong(song: SongRef): MrSong {
  return {
    hash: song.hash,
    title: song.name,
    artist: song.artist,
    coverUrl: song.coverUrl,
    audioUrl: song.audioUrl,
    duration: 0
  };
}

/** 我们的 `LineFrame[]` → 移植层 `lyricsLines` 的元素形状（`06-lyrics/00-lyrics-fetch-parse.js:630`）。
 *
 * 移植层行对象：`{ t: 秒, duration: 秒, text, words: [{ text, t, d, c0, c1 }], charCount, source }`
 * —— 时间全部是**秒**，`words` 是字级（`d` 为时长）。
 */
function toPortLines(doc: LyricsDoc): { lines: unknown[]; translations: unknown[] } {
  const lines = doc.lines.map((line) => {
    const words = line.chars.map((char) => {
      const start = char.startMs / 1000;
      const end = Math.max(char.endMs / 1000, start + 0.06);
      return {
        text: char.text,
        t: start,
        d: Math.max(0.06, end - start),
        c0: 0,
        c1: char.text.length
      };
    });
    /* c0/c1 是「本字在整行文本里的字符区间」，移植层用它做逐字擦除定位 */
    let cursor = 0;
    for (const word of words) {
      word.c0 = cursor;
      cursor += word.text.length;
      word.c1 = cursor;
    }
    return {
      t: line.startMs / 1000,
      duration: Math.max(0.1, (line.endMs - line.startMs) / 1000),
      text: line.text,
      words,
      charCount: Math.max(1, line.text.length),
      source: words.length > 0 ? 'yrc-word' : 'yrc-line',
      /* 译文是**挂在行上**的（`06-lyrics/00-lyrics-fetch-parse.js:588-594` 把 tlyric 合并进
       * `line.translation`），舞台渲染只读 `entry.translation`（`14-stage-lyrics-rendering.js:2681`）。
       * 单独另给一个 translationLines 数组是宿主/桌面歌词那条路用的，舞台不读。 */
      ...(line.translated !== undefined && line.translated !== ''
        ? { translation: line.translated, translationTime: line.startMs / 1000, translationSource: 'krc' }
        : {})
    };
  });
  /* 译文行与正文行同形状（`applyLyricsState` 对两者一视同仁）：
   * 没有字级标签的译文行 `words: []`、`source: 'lrc-line'`。空译文整行丢弃。 */
  const translations = doc.lines
    .filter((line) => line.translated !== undefined && line.translated !== '')
    .map((line) => ({
      t: line.startMs / 1000,
      duration: Math.max(0.1, (line.endMs - line.startMs) / 1000),
      text: line.translated ?? '',
      words: [],
      charCount: Math.max(1, (line.translated ?? '').length),
      source: 'lrc-line'
    }));
  return { lines, translations };
}

export class Session {
  private readonly options: SessionOptions;
  private state: SessionState = 'idle';
  private probe: AudioProbe | null = null;
  private watcher: LyricsPageWatcher | null = null;
  private overlay: PortOverlay | null = null;
  private hostConsole: HostConsoleHandle | null = null;
  private launcher: PortLauncher | null = null;
  private bridge: MrBridge | null = null;
  private fakeAudio: FakeAudio | null = null;
  private readonly portState: PortRuntimeState = {
    song: null,
    lyrics: null,
    spectrum: { bass: 0, mid: 0, treble: 0, level: 0 },
    time: { currentTime: 0, paused: true, duration: 0 }
  };
  private song: SongRef | null = null;
  private lyrics: LyricsDoc | null = null;
  private lyricsStatus: 'ok' | 'pending' | 'error' = 'pending';
  private lyricsToken = 0;
  private errorCount = 0;
  private mountCountValue = 0;
  private frameHandle = 0;
  private songPollHandle: number | null = null;
  private lastFrameAt = 0;
  private lastPlaying: boolean | null = null;
  private audioBoundEl: HTMLAudioElement | null = null;
  private stageEnabled = false;
  private fps = 0;
  private unsubscribers: (() => void)[] = [];
  private disposed = false;

  /* 启动预算口径（docs/07 §7：首帧 ≤250ms）；0 表示该里程碑尚未到达 */
  private timingStartAt = 0;
  private timingMountAt = 0;
  private timingFirstFrameAt = 0;
  private timingFirstLyricsAt = 0;

  constructor(options: SessionOptions) {
    this.options = options;
  }

  get mountCount(): number {
    return this.mountCountValue;
  }

  get currentState(): SessionState {
    return this.state;
  }

  start(): void {
    if (this.state !== 'idle' || this.disposed) return;
    this.timingStartAt = this.options.target.performance.now();
    emitDiagnostic('boot', 'session.start');
    this.reportBundleHealth();

    const probe = installAudioProbe(this.options.target);
    this.probe = probe;

    this.unsubscribers.push(
      onDiagnostic((diagnostic) => {
        if (diagnostic.kind === 'error') this.errorCount += 1;
      })
    );

    /* 播放器元素可能晚于挂载才创建（宿主切歌会换 src，但元素通常复用）——
     * 每次 play / loadedmetadata 都补一次桥接，已经绑过就跳过。 */
    this.unsubscribers.push(
      probe.onChange((kind) => {
        if (kind === 'play' || kind === 'metadata') this.ensureAudioBridge();
      })
    );

    this.whenDomReady(() => {
      if (this.disposed) return;
      this.watcher = watchLyricsPage(this.options.doc, (present) => {
        if (present) this.mount();
        else this.unmount();
      });
      this.pollSong();
      this.songPollHandle = this.options.target.setInterval(() => this.pollSong(), TIMING.songPollMs);
    });

    /* 原版 10-shell/01-viewport-resize-shortcuts.js:18-21 的 window resize → 重排视口。
     * 那个模块不在移植集合里，我们自己接上（只转发，算法在移植层）。 */
    const onResize = (): void => {
      if (this.launcher?.active === true) this.launcher.refreshViewport('resize');
    };
    this.options.target.addEventListener('resize', onResize);
    this.unsubscribers.push(() => this.options.target.removeEventListener('resize', onResize));

    const tick = (now: number): void => {
      if (this.disposed) return;
      this.frame(now);
      this.frameHandle = this.options.target.requestAnimationFrame(tick);
    };
    this.frameHandle = this.options.target.requestAnimationFrame(tick);
  }

  /** 移植包在 MAIN world 顶层执行失败时，异常不会进我们的诊断环 —— 这里把它捞出来报一次。 */
  private reportBundleHealth(): void {
    const host = this.options.target as Window & {
      __moelyricsBootError?: { message?: string; stack?: string };
      __moelyricsVendor?: Record<string, unknown>;
    };
    const bootError = host.__moelyricsBootError;
    if (bootError !== undefined && bootError !== null) {
      emitDiagnostic(
        'error',
        'port.bundle',
        `${String(bootError.message ?? '')}\n${String(bootError.stack ?? '').slice(0, 600)}`
      );
    }
    const vendor = host.__moelyricsVendor;
    if (vendor !== undefined && vendor !== null) {
      emitDiagnostic('boot', 'port.vendor', JSON.stringify(vendor));
    }
  }

  private whenDomReady(run: () => void): void {
    const doc = this.options.doc;
    if (doc.body !== null && doc.documentElement !== null) {
      run();
      return;
    }
    const onReady = (): void => {
      doc.removeEventListener('DOMContentLoaded', onReady);
      if (!this.disposed) run();
    };
    doc.addEventListener('DOMContentLoaded', onReady, { once: true });
    this.unsubscribers.push(() => doc.removeEventListener('DOMContentLoaded', onReady));
  }

  /** 每帧：把探针真值（毫秒 → 秒）喂给移植层，顺手统计 fps */
  private frame(now: number): void {
    if (this.lastFrameAt > 0) {
      const delta = now - this.lastFrameAt;
      if (delta > 0) {
        const instant = 1000 / delta;
        this.fps = this.fps === 0 ? instant : this.fps * (1 - FPS_SMOOTHING) + instant * FPS_SMOOTHING;
      }
    }
    this.lastFrameAt = now;
    /* 首帧口径：只统计「歌词页已挂载」之后的帧（挂载前的后台帧不算启动预算） */
    if (this.timingFirstFrameAt === 0 && this.state === 'active') this.timingFirstFrameAt = now;

    const truth = safe('session.truth', () => this.probe?.truth() ?? null) ?? null;
    if (truth !== null) {
      this.portState.time = {
        currentTime: truth.positionMs / 1000,
        duration: truth.durationMs / 1000,
        paused: truth.paused
      };
      /* 播放态每帧同步一份（移植层用它决定粒子透明度与呼吸），只在变化时写 */
      const playing = truth.paused !== true;
      if (playing !== this.lastPlaying) {
        this.lastPlaying = playing;
        const state = this.bridge?.state as { setPlaying?: (value: boolean) => void } | undefined;
        try {
          state?.setPlaying?.(playing);
        } catch (error) {
          this.log('warn', 'frame.setPlaying', error);
        }
      }
    }
  }

  private log(level: MrLogLevel, message: string, detail?: unknown): void {
    const text =
      detail === undefined
        ? ''
        : detail instanceof Error
          ? `${detail.name}: ${detail.message}\n${String(detail.stack ?? '').split('\n').slice(0, 6).join('\n')}`
          : String(detail);
    if (level === 'error') {
      this.errorCount += 1;
      emitDiagnostic('error', `port.${message}`, text);
      return;
    }
    if (level === 'warn') emitDiagnostic('warn', `port.${message}`, text);
  }

  private resolveHost(): HTMLElement | null {
    const doc = this.options.doc;
    const screen = doc.querySelector<HTMLElement>(SELECTORS.lyricsScreen);
    if (screen !== null) return screen;
    return doc.querySelector<HTMLElement>(SELECTORS.lyricsBg);
  }

  private mount(): void {
    const host = this.resolveHost();
    if (host === null) {
      emitDiagnostic('warn', 'session.mount', '找不到 .lyrics-screen / .lyrics-bg');
      return;
    }

    if (this.overlay === null) {
      this.overlay = createPortOverlay(this.options.doc);
    }
    /* 顺序不能换：移植层在模块顶层就往 #canvas-container 里 append canvas */
    this.overlay.attach(host);

    if (this.bridge === null) {
      this.bridge = createAdapter({
        root: this.overlay.root,
        canvasContainer: this.overlay.canvasContainer,
        state: this.portState,
        assets: () => getExtensionAssets(),
        storage: this.options.target.localStorage,
        log: (level, message, detail) => this.log(level, message, detail)
      });
      this.fakeAudio = createFakeAudio(this.portState);
      this.launcher = createLauncher({
        target: this.options.target,
        doc: this.options.doc,
        bridge: this.bridge,
        fakeAudio: this.fakeAudio,
        log: (level, message, detail) => this.log(level, message, detail)
      });
    }

    this.launcher?.ensure();
    this.launcher?.activate();
    this.state = 'active';
    this.mountCountValue += 1;
    /* 挂载里程碑：overlay 已挂 + 移植包已执行完（首帧/首行歌词都相对这个点计时） */
    if (this.timingMountAt === 0) this.timingMountAt = this.options.target.performance.now();
    emitDiagnostic('boot', `session.mount #${this.mountCountValue}`);

    /* 歌词页是 v-if 浮层：每次挂载都对齐一次视口（原版在 resize/全屏切换时也会这么做） */
    this.launcher?.refreshViewport('mount');

    /* 宿主左侧「原版控制台」增强：透明度 / DIY 拖动缩放 / 重置（面板同时在同一个位置替换掉宿主那 5 项失效设置）
     * 总开关在面板里，关闭时回调 onEnabledChange → 退出接管、把歌词页交回宿主。 */
    if (this.hostConsole === null) {
      this.hostConsole = createHostConsole({
        doc: this.options.doc,
        root: this.overlay.root,
        log: (level, message, detail) => this.log(level, message, detail),
        onEnabledChange: (enabled) => this.setTakeover(enabled)
      });
      this.hostConsole.mount();
    } else {
      this.hostConsole.refresh();
    }
    // 上次退出时插件是关闭态：这次挂载也不要接管
    if (this.hostConsole.state().enabled !== true) this.setTakeover(false);

    /* 关键：模块在顶层把 lyricsLines/playQueue/playing 全部重置为空，
     * 所以在 ensure() 之后必须把已有状态重新灌一遍（首次挂载时歌词/歌曲可能先于挂载就绪）。 */
    this.reapplyState();
  }

  /**
   * 插件总开关：决定是否接管歌词页。
   * 关闭时不销毁 overlay（面板要继续可用，否则关掉就再也打不开了），只：
   *   - 停掉移植层的帧循环（launcher.deactivate 会停下 bundle 的 rAF 闸门）；
   *   - 由 `body.moelyrics-off` 的 CSS 隐藏舞台层、放开宿主歌词与宿主设置面板；
   *   - 控制台的透明度/位移/缩放还原（在 host-console 里做）。
   */
  private setTakeover(enabled: boolean): void {
    try {
      if (enabled) {
        this.launcher?.activate();
        this.launcher?.refreshViewport('enabled');
        this.reapplyState();
      } else {
        this.launcher?.deactivate();
      }
      this.log('info', 'session.takeover', enabled ? 'on' : 'off');
    } catch (error) {
      warn('session.takeover', error);
    }
  }

  /** 把 session 侧已就绪的状态灌进移植层（挂载后、切歌后、播停切换时都走这里） */
  private reapplyState(): void {
    const state = this.bridge?.state;
    if (state === undefined) return;
    try {
      /* 舞台层只建一次（原版启动脚本里那三行 if），重复调用会叠层 */
      if (!this.stageEnabled) {
        const report = (
          state as { enableLyricsStage?: () => Record<string, boolean> }
        ).enableLyricsStage?.();
        const diy = (state as { enableDiyMode?: () => boolean }).enableDiyMode?.();
        /* 面板总初始化：原版在启动绑定里调 bindFxPanel()（那段外壳没移植）。
         * 不调它 → 视觉预设区空、滑条拖不动、开关点了不生效。 */
        const panel = (
          state as {
            enableFxPanel?: () => {
              bound: boolean;
              presets: number;
              colorRows: number;
              ranges: number;
              toggles: number;
              error: string | null;
            };
          }
        ).enableFxPanel?.();
        this.stageEnabled = true;
        emitDiagnostic(
          'boot',
          'session.stage',
          `${JSON.stringify(report ?? null)} diy=${String(diy)} panel=${JSON.stringify(panel ?? null)}`
        );
        /* 面板 DOM 被 organizeFxConsoleWorkspace 重建过，委托要在重建之后再确认一次
         * （监听装在 overlay 根上，重建不影响；这里只做一次计数核对）。 */
        const inline = (
          state as { inlineHandlerReport?: () => Record<string, unknown> }
        ).inlineHandlerReport?.();
        if (inline !== undefined) {
          emitDiagnostic('boot', 'session.inline', JSON.stringify(inline));
        }
      }
      const song = this.portState.song;
      /* 队列：优先用宿主真实的 MusicQueue（96 首），这样 beatMapSongKey / 队列节拍预热 /
       * 封面与水印取的都是「播放列表里的这首歌」；拿不到时才退化成单曲队列。 */
      const hostQueue = readQueue(this.options.target);
      if (hostQueue !== null) {
        state.setQueue(hostQueue.songs, hostQueue.index);
      } else if (song !== null) {
        state.setQueue(
          [{ hash: song.hash, name: song.title, author: song.artist, img: song.coverUrl, url: song.audioUrl }],
          0
        );
      }
      state.setPlaying(this.portState.time.paused !== true);
      if (this.lyrics !== null) this.feedLyrics(this.lyrics);
      const applied = (state as { applySong?: (value: unknown) => boolean }).applySong?.(song === null ? null : {
        hash: song.hash,
        name: song.title,
        author: song.artist,
        cover: song.coverUrl,
        img: song.coverUrl,
        url: song.audioUrl,
        timeLength: song.duration
      });
      (state as { setParticleVisible?: (visible: boolean) => boolean }).setParticleVisible?.(true);
      this.ensureAudioBridge();
      emitDiagnostic('boot', 'session.reapply', `${song === null ? 'no-song' : song.hash} applied=${String(applied)}`);
    } catch (error) {
      this.log('error', 'reapplyState', error);
    }
  }

  /** P3 音频桥：把探针截获到的真 `<audio>` 交给移植层，由原版 initAudio() 建图。
   *  只在元素变化时做一次 —— createMediaElementSource 对同一元素只能绑一次。 */
  private ensureAudioBridge(): void {
    const element = this.probe?.element() ?? null;
    if (element === null || this.launcher === null) return;
    if (this.audioBoundEl === element) return;
    this.audioBoundEl = element;
    const result = this.launcher.bindRealAudio(element);
    emitDiagnostic('boot', 'session.audio', JSON.stringify(result));
  }

  /** 移植层音频图里的实时频段（P3 之后由原版 main loop 自己算，这里只读取快照） */
  private readBeat(): BeatSample {
    const state = this.bridge?.state as
      | { audioGraph?: () => { bands?: { bass?: number; mid?: number; treble?: number; beatPulse?: number } | null } }
      | undefined;
    const graph = safe('session.readBeat', () => state?.audioGraph?.()) ?? null;
    const bands = graph?.bands ?? null;
    if (bands === null || bands === undefined) return ZERO_BEAT;
    const bass = typeof bands.bass === 'number' ? bands.bass : 0;
    const beat = typeof bands.beatPulse === 'number' ? bands.beatPulse : 0;
    return { pulse: beat, punch: beat, bass, roll: 0 };
  }

  private unmount(): void {
    this.launcher?.deactivate();
    this.overlay?.detach();
    this.state = 'idle';
    emitDiagnostic('boot', 'session.unmount');
  }

  /** 扩展资源地址由隔离世界异步送达（主世界没有 chrome.runtime）。
   *
   * adapter 上的 `skullBinUrl` / `tempoScriptUrl` / `workshopBridgeUrl` 是 getter，地址一到
   * 下次读就是新值，不用重灌。唯一要补的是：骷髅点云加载失败会把 `skullParticleAsset.failed`
   * 钉死（`02-visual/01-float-skull-backcover.js:223-245`），而首次失败的原因往往正是地址还没到
   * ——`fetch('')` 会拿到宿主自己的 index.html（200 / 1742 B），校验 `byteLength % 20` 直接判无效。
   * 所以地址到达后要解一次锁，让下一帧 `updateSkullParticleLayer` 重新去拉。
   */
  refreshAssets(): void {
    const assets = getExtensionAssets();
    if (assets.skullBinUrl === '' && assets.tempoScriptUrl === '') return;
    const state = this.bridge?.state as unknown as
      | { resetSkullAsset?: () => boolean; assets?: () => unknown }
      | undefined;
    if (state === undefined) {
      emitDiagnostic('info', 'session.assets', 'received-before-mount');
      return;
    }
    const unlocked = typeof state.resetSkullAsset === 'function' ? safe('session.resetSkullAsset', state.resetSkullAsset) : false;
    const detail = typeof state.assets === 'function' ? safe('session.assets', state.assets) : null;
    emitDiagnostic('info', 'session.assets', `unlocked=${String(unlocked)} ${errorText(detail ?? '')}`);
  }

  private pollSong(): void {
    const song = safe('session.pollSong', () => readSong(this.options.target)) ?? null;
    const hash = song === null ? '' : song.hash;
    const previousHash = this.song === null ? '' : this.song.hash;
    this.song = song;
    this.portState.song = song === null ? null : toPortSong(song);
    if (hash !== '' && hash !== previousHash) {
      /* 切歌立刻清空：新歌可能根本没有歌词（empty-parse），
       * 不清的话舞台上会继续显示上一首的歌词 —— 原版切歌时会重建歌词状态。 */
      this.clearLyrics();
      this.loadLyrics(hash);
      /* 切歌：封面/队列要重新灌，否则舞台仍是上一首的封面点阵 */
      if (this.state === 'active') this.reapplyState();
    }
  }

  /** 把移植层的歌词状态清空（原版 applyOriginalLyricsState([]) 会清掉舞台层） */
  private clearLyrics(): void {
    this.lyrics = null;
    const state = this.bridge?.state;
    if (state === undefined) return;
    try {
      state.setLyrics([], null, false);
    } catch (error) {
      this.log('warn', 'clearLyrics', error);
    }
  }

  /** 开发用：按 hash 直接试取一首歌的歌词，回报行数/译文数（P2 数据层核对用）。
   *  不改变当前会话的歌词状态，只读。 */
  async probeLyrics(hash: string): Promise<Record<string, unknown>> {
    const api = (this.options.target as Window & { kugouapi?: unknown }).kugouapi;
    if (api === undefined || api === null) return { ok: false, reason: 'no-kugouapi' };
    try {
      const result = await loadLyricsForHash(api as Parameters<typeof loadLyricsForHash>[0], hash);
      if (result.ok !== true) return { ok: false, reason: result.reason, detail: result.detail ?? '' };
      const doc = result.doc;
      const { translations } = toPortLines(doc);
      return {
        ok: true,
        hash,
        lines: doc.lines.length,
        translations: translations.length,
        hasTranslation: doc.hasTranslation,
        source: doc.source,
        totalMs: doc.totalMs,
        sample: doc.lines.slice(0, 3).map((line) => ({
          t: Math.round(line.startMs) / 1000,
          text: line.text,
          translated: line.translated ?? null,
          chars: line.chars.length
        }))
      };
    } catch (error) {
      return { ok: false, reason: 'throw', detail: errorText(error) };
    }
  }

  private loadLyrics(hash: string): void {
    const api = (this.options.target as Window & { kugouapi?: unknown }).kugouapi;
    if (api === undefined || api === null) {
      this.lyricsStatus = 'error';
      emitDiagnostic('warn', 'session.lyrics', 'kugouapi 不可用（不是主世界？）');
      return;
    }
    const token = ++this.lyricsToken;
    this.lyricsStatus = 'pending';
    void loadLyricsForHash(api as Parameters<typeof loadLyricsForHash>[0], hash)
      .then((result: LyricsLoadResult) => {
        if (this.disposed || token !== this.lyricsToken) return;
        if (result.ok !== true) {
          this.lyricsStatus = 'error';
          this.clearLyrics();
          emitDiagnostic('warn', 'session.lyrics', `加载失败: ${result.reason}`);
          return;
        }
        this.lyrics = result.doc;
        this.lyricsStatus = 'ok';
        this.feedLyrics(result.doc);
      })
      .catch((error: unknown) => {
        if (token !== this.lyricsToken) return;
        this.lyricsStatus = 'error';
        warn('session.lyrics', error);
      });
  }

  private feedLyrics(doc: LyricsDoc): void {
    const state = this.bridge?.state;
    if (state === undefined) return;
    const { lines, translations } = toPortLines(doc);
    const portLyrics: MrLyrics = {
      format: 'krc',
      duration: (doc.totalMs ?? 0) / 1000,
      hasTranslation: doc.hasTranslation,
      lines: doc.lines.map<MrLine>((line) => ({
        start: line.startMs / 1000,
        end: line.endMs / 1000,
        text: line.text,
        chars: line.chars.map((char) => ({
          char: char.text,
          start: char.startMs / 1000,
          end: char.endMs / 1000
        })),
        ...(line.translated === undefined ? {} : { translated: line.translated })
      }))
    };
    this.portState.lyrics = portLyrics;
    try {
      state.setLyrics(lines, translations, doc.source === 'krc');
      /* 首行歌词上屏的里程碑（只在首次挂载且真有歌词时记一次） */
      if (this.timingFirstLyricsAt === 0 && this.state === 'active' && lines.length > 0) {
        this.timingFirstLyricsAt = this.options.target.performance.now();
      }
    } catch (error) {
      warn('session.feedLyrics', error);
    }
    /* 原版播放事件链会自行把歌词从「轻量 textOnly」升级到完整图层（描边 readability +
     * 每行 glow），但我们是外部注入，那条链不会走 —— 不补这一下，常驻行永远只有 primary 层。
     * 出处：vendor/mineradio/modules/02-visual/14-stage-lyrics-rendering.js:3054/670。 */
    try {
      const warm = state.warmupLyricsLayers?.('session-lyrics');
      if (warm !== undefined && warm.error !== null) warn('session.warmupLyrics', warm.error);
    } catch (error) {
      warn('session.warmupLyrics', error);
    }
    emitDiagnostic('boot', 'session.lyrics', `${lines.length} 行`);
  }

  snapshot(): HudSnapshot | null {
    const truth = safe('session.snapshot.truth', () => this.probe?.truth() ?? null) ?? null;
    const lines = this.lyrics?.lines ?? [];
    const positionMs = this.portState.time.currentTime * 1000;
    let lineIndex = -1;
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index];
      if (line !== undefined && line.startMs <= positionMs) lineIndex = index;
      else if (line !== undefined && line.startMs > positionMs) break;
    }
    const current = lineIndex >= 0 ? lines[lineIndex] : undefined;
    return {
      state: this.state,
      positionMs,
      durationMs: this.portState.time.duration * 1000,
      playing: truth !== null && !truth.paused,
      lineIndex,
      lineCount: lines.length,
      lineText: current === undefined ? '' : current.text,
      charIndex: -1,
      charCount: current === undefined ? 0 : current.chars.length,
      progress01: 0,
      fps: Math.round(this.fps),
      audio: truth === null ? 'missing' : 'ok',
      lyrics: this.lyricsStatus,
      errorCount: this.errorCount,
      beat: this.readBeat(),
      beatSource: 'realtime'
    };
  }

  /** 启动预算：挂载/首帧/首行歌词的耗时（毫秒，未到达记 0） */
  timing(): SessionTiming {
    const now = this.options.target.performance.now();
    const base = this.timingStartAt;
    const mount = this.timingMountAt;
    const rel = (mark: number, origin: number): number =>
      mark === 0 || origin === 0 ? 0 : Math.round((mark - origin) * 10) / 10;
    return {
      sinceStartMs: rel(now, base),
      launchExecMs: this.launcher?.execMs ?? 0,
      mountMs: rel(mount, base),
      firstFrameMs: rel(this.timingFirstFrameAt, mount),
      firstLyricsMs: rel(this.timingFirstLyricsAt, mount),
      mountCount: this.mountCountValue
    };
  }

  /** 开发期诊断：移植层内部状态 + 渲染统计 */
  portSnapshot(): Record<string, unknown> | null {
    const launcher = this.launcher;
    if (launcher === undefined || launcher === null) return null;
    return {
      launched: launcher.launched,
      active: launcher.active,
      overlay: this.overlay === null ? null : { attached: this.overlay.attached },
      state: launcher.snapshot(),
      render: launcher.renderInfo()
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.state = 'destroyed';

    if (this.frameHandle !== 0) {
      this.options.target.cancelAnimationFrame(this.frameHandle);
      this.frameHandle = 0;
    }
    if (this.songPollHandle !== null) {
      this.options.target.clearInterval(this.songPollHandle);
      this.songPollHandle = null;
    }
    try {
      this.launcher?.deactivate();
    } catch (error) {
      warn('session.dispose.launcher', error);
    }
    try {
      this.hostConsole?.dispose();
    } catch (error) {
      warn('session.dispose.hostConsole', error);
    }
    this.hostConsole = null;
    try {
      this.overlay?.destroy();
    } catch (error) {
      warn('session.dispose.overlay', error);
    }
    this.overlay = null;
    this.watcher?.stop();
    this.watcher = null;
    this.probe?.dispose();
    this.probe = null;
    for (const unsubscribe of this.unsubscribers) {
      try {
        unsubscribe();
      } catch (error) {
        warn('session.unsubscribe', error);
      }
    }
    this.unsubscribers = [];
    emitDiagnostic('boot', 'session.dispose');
  }
}
