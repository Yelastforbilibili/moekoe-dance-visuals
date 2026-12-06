/** 移植层启动器：把 bundle（62 个 Mineradio 模块 + prologue/stubs/epilogue）拉起一次。
 *
 * 时序（关键，错了会白屏或抛错）：
 *   1. overlay 的 `#canvas-container` 必须先存在 —— `01-scene/00-renderer-quality.js:177-186`
 *      在**模块顶层**就 `new THREE.WebGLRenderer()` 并往这个 id 里 append canvas；
 *   2. `__moelyricsLaunch(env)` 同步跑完 62 个模块：此时它已经创建了 renderer、准备好了
 *      所有几何/材质，但渲染循环被 prologue 的 rAF 闸门拦住（回调排队，不执行）；
 *   3. 立刻 `MR.state.bindAudio(fakeAudio)` —— 因为 `11-main-loop.js:474` 是**无保护**读取
 *      `audio.currentTime`，必须先有替身；
 *   4. 补一次 `DOMContentLoaded`（`06-sonic-audio-monitor.js:735` 要它才绑控件）；
 *   5. `MR.runtime.setActive(true)` 放行闸门，队列里的回调真正开始跑。
 *
 * 整个 bundle 只能执行一次（模块有顶层副作用），所以 ensure() 可重入、不可重复执行。
 */
import type { FakeAudio } from './adapter';
import type { MrAdapter, MrLogLevel } from './types';

/** prologue / epilogue 挂在 MR 上的东西（同一个对象，TS 侧只能按结构断言） */
export interface PortStateBridge {
  bindAudio(element: FakeAudio): unknown;
  getAudio(): unknown;
  setQueue(queue: unknown[], index: number): void;
  getQueue(): { playQueue: unknown[]; currentIdx: number };
  setPlaying(value: boolean): void;
  isPlaying(): boolean;
  setLyrics(lines: unknown[], translations: unknown[] | null, nativeKaraoke: boolean): void;
  /** 补调原版「播放恢复 / 轻量轨升级」入口，让常驻行建出描边与辉光层 */
  warmupLyricsLayers?(reason: string): { resume: boolean; upgrade: boolean; error: string | null };
  getLyrics(): {
    lines: unknown[];
    translations: unknown[];
    nativeKaraoke: boolean;
    visible: boolean;
    timingSource: string;
  };
  setAnalyser(node: unknown): void;
  setBands(values: { bass?: number; mid?: number; treble?: number; energy?: number } | null): void;
  snapshot(): Record<string, unknown>;
  renderInfo(): Record<string, number | null> | null;
  resize(width: number, height: number): void;
  uniforms(): unknown;
  /** 等价于原版 `10-shell/01-viewport-resize-shortcuts.js:2-11 refreshMainRendererViewport()` */
  refreshViewport(reason: string): void;
  /** 把宿主的真 `<audio>` 交给移植层，并调用原版 `initAudio()` 建音频图（P3 音频桥） */
  bindRealAudio(element: HTMLAudioElement | null): Record<string, unknown>;
  /** 音频图现状（验收用） */
  audioGraph(): Record<string, unknown>;
}

export interface MrBridge extends MrAdapter {
  state?: PortStateBridge;
  runtime?: { setActive(active: boolean): void; isActive(): boolean };
  musicTempo?: () => unknown;
}

interface LaunchEnv {
  storage: Storage;
  desktopWindow: unknown;
  MR: MrBridge;
}

interface LaunchHost extends Window {
  __moelyricsLaunch?: (env: LaunchEnv) => void;
}

export interface LauncherOptions {
  readonly target: Window;
  readonly doc: Document;
  readonly bridge: MrBridge;
  readonly fakeAudio: FakeAudio;
  readonly log: (level: MrLogLevel, message: string, detail?: unknown) => void;
}

export interface PortLauncher {
  /** 首次调用时真正执行 bundle；重复调用返回 false */
  ensure(): boolean;
  /** 放行渲染循环（歌词页出现） */
  activate(): void;
  /** 冻结渲染循环（歌词页关闭）—— 保留所有资源，可再次激活 */
  deactivate(): void;
  /** 视口变化：原版的 refreshMainRendererViewport() + 三档延迟重试 */
  refreshViewport(reason: string): void;
  /** 音频桥：把真 `<audio>` 交给移植层并建图，返回建图结果 */
  bindRealAudio(element: HTMLAudioElement | null): Record<string, unknown>;
  readonly launched: boolean;
  readonly active: boolean;
  /** bundle 执行耗时（ms），首帧预算的一半 */
  readonly execMs: number | null;
  snapshot(): Record<string, unknown> | null;
  renderInfo(): Record<string, number | null> | null;
}

export function createLauncher(options: LauncherOptions): PortLauncher {
  const { target, doc, bridge, fakeAudio, log } = options;
  let launched = false;
  let active = false;
  let execMs: number | null = null;

  const host = target as LaunchHost;

  const activate = (): void => {
    if (!launched) return;
    if (active) return;
    active = true;
    try {
      bridge.runtime?.setActive(true);
    } catch (error) {
      log('error', 'launcher.activate failed', error);
    }
  };

  const deactivate = (): void => {
    if (!active) return;
    active = false;
    try {
      bridge.runtime?.setActive(false);
    } catch (error) {
      log('error', 'launcher.deactivate failed', error);
    }
  };

  const ensure = (): boolean => {
    if (launched) return false;
    const launch = host.__moelyricsLaunch;
    if (typeof launch !== 'function') {
      log('error', 'launcher: window.__moelyricsLaunch 不存在（bundle 没被内联进 content-main.js？）');
      return false;
    }
    launched = true;
    const t0 = target.performance?.now?.() ?? Date.now();
    try {
      launch({
        storage: bridge.storage,
        desktopWindow: null,
        MR: bridge
      });
    } catch (error) {
      log('error', 'launcher: 移植层执行抛错', error);
      return false;
    }
    const t1 = target.performance?.now?.() ?? Date.now();
    execMs = Math.round((t1 - t0) * 10) / 10;
    log('info', `launcher: 移植包执行完成 ${execMs}ms`);

    const state = bridge.state;
    if (state === undefined) {
      log('error', 'launcher: MR.state 未建立（epilogue 没执行到？）');
      return false;
    }
    try {
      state.bindAudio(fakeAudio);
    } catch (error) {
      log('error', 'launcher: bindAudio failed', error);
    }

    /* 06-sonic-audio-monitor.js:735 只在 DOMContentLoaded 时绑定控件；
     * 宿主页面此时早已 ready，补一次合成事件即可（幂等，重复补无害）。 */
    try {
      doc.dispatchEvent(new Event('DOMContentLoaded', { bubbles: false }));
    } catch (error) {
      log('warn', 'launcher: 合成 DOMContentLoaded 失败', error);
    }

    return true;
  };

  return {
    ensure,
    activate,
    deactivate,
    refreshViewport(reason: string): void {
      const state = bridge.state;
      if (state === undefined) return;
      /* 原版 10-shell/01-viewport-resize-shortcuts.js:12-17 scheduleMainRendererViewportRefresh：
         立即一次 + 48/140/320ms 三档重试（大窗口切换时宿主布局会晚一拍） */
      const run = (): void => {
        try {
          state.refreshViewport(reason);
        } catch (error) {
          log('warn', 'launcher.refreshViewport failed', error);
        }
      };
      run();
      for (const delay of [48, 140, 320]) {
        target.setTimeout(run, delay);
      }
    },
    bindRealAudio(element: HTMLAudioElement | null): Record<string, unknown> {
      const state = bridge.state;
      if (state === undefined) return { ok: false, reason: 'no-state' };
      try {
        const result = state.bindRealAudio(element);
        log('info', 'launcher.bindRealAudio', result);
        return result;
      } catch (error) {
        log('warn', 'launcher.bindRealAudio failed', error);
        return { ok: false, reason: 'throw' };
      }
    },
    get launched(): boolean {
      return launched;
    },
    get active(): boolean {
      return active;
    },
    get execMs(): number | null {
      return execMs;
    },
    snapshot(): Record<string, unknown> | null {
      try {
        return bridge.state ? bridge.state.snapshot() : null;
      } catch (error) {
        log('warn', 'launcher.snapshot failed', error);
        return null;
      }
    },
    renderInfo(): Record<string, number | null> | null {
      try {
        return bridge.state ? bridge.state.renderInfo() : null;
      } catch {
        return null;
      }
    }
  };
}
