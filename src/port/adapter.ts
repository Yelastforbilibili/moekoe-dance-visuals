/** 适配层：把宿主的真实数据接成移植层看得懂的东西。
 *
 * 移植层（62 个 Mineradio 模块）只认三样外部输入：
 *   1. 全局变量 `audio`（`00-state/00-core-stores.js:6`）—— 它读 `audio.currentTime`（秒）；
 *   2. 若干裸标识符（`currentSong`、`beatMapReadyForCamera` 等，见 stubs/epilogue）；
 *   3. `MR` 对象（prologue 里注入）—— 只用于 tempo 脚本地址、骷髅素材地址、日志、rAF 启停。
 *
 * 所以这里**不重写任何渲染逻辑**，只做两件事：提供一个活体 `audio` 替身（读探针真值），
 * 以及一份稳定的 `MR` 实现。数据方向永远是「宿主 → 移植层」，绝不反向驱动宿主播放。
 */
import type {
  MrAdapter,
  MrLine,
  MrLyrics,
  MrLogLevel,
  MrSong,
  MrSpectrum,
  MrTime,
  MrViewport
} from './types';
import type { ExtensionAssets } from '../shared/assets';

export interface PortRuntimeState {
  song: MrSong | null;
  lyrics: MrLyrics | null;
  spectrum: MrSpectrum;
  /** 秒；由 session 每次写入 */
  time: MrTime;
}

export interface AdapterOptions {
  readonly root: HTMLElement;
  readonly canvasContainer: HTMLElement;
  readonly state: PortRuntimeState;
  /** 扩展资源地址；**必须是 getter**：隔离世界可能比主世界晚一步把地址送过来 */
  readonly assets: () => ExtensionAssets;
  readonly storage: Storage;
  readonly log: (level: MrLogLevel, message: string, detail?: unknown) => void;
}

/** 移植层会读的属性集（全部只读；写入会被忽略，免得它把时间轴改坏）。 */
const AUDIO_PASSTHROUGH = [
  'currentTime',
  'duration',
  'paused',
  'readyState',
  'seeking',
  'ended',
  'volume',
  'muted',
  'playbackRate',
  'defaultPlaybackRate',
  'src',
  'currentSrc',
  'buffered',
  'networkState',
  'seeking'
] as const;

/** 移植层可能调用的方法：一律给「无害实现」，因为播放权在宿主手里。 */
const AUDIO_METHODS = [
  'play',
  'pause',
  'load',
  'addEventListener',
  'removeEventListener',
  'dispatchEvent',
  'canPlayType',
  'fastSeek'
] as const;

export type FakeAudio = Record<string, unknown>;

/** 构造 `audio` 替身：一次创建、活体读取，避免每帧拷贝造成抖动。 */
export function createFakeAudio(state: PortRuntimeState): FakeAudio {
  const element: FakeAudio = {
    /* 让 `audio instanceof HTMLMediaElement` 之类判断不成立但也不抛 */
    nodeType: 1,
    tagName: 'AUDIO',
    constructor: { name: 'HTMLAudioElement' }
  };

  for (const key of AUDIO_PASSTHROUGH) {
    Object.defineProperty(element, key, {
      enumerable: true,
      configurable: true,
      get(): unknown {
        switch (key) {
          case 'currentTime':
            return state.time.currentTime;
          case 'duration':
            return state.time.duration;
          case 'paused':
            return state.time.paused;
          case 'readyState':
            return state.time.duration > 0 ? 4 : 0;
          case 'seeking':
          case 'ended':
            return false;
          case 'volume':
            return 1;
          case 'muted':
            return false;
          case 'playbackRate':
          case 'defaultPlaybackRate':
            return 1;
          case 'src':
          case 'currentSrc':
            return state.song === null ? '' : state.song.audioUrl;
          case 'buffered':
            return { length: 0, start: () => 0, end: () => 0 };
          case 'networkState':
            return 1;
          default:
            return undefined;
        }
      },
      set(): void {
        /* 忽略写入：seek/音量都由宿主负责 */
      }
    });
  }

  for (const method of AUDIO_METHODS) {
    element[method] = function (): unknown {
      if (method === 'play') return Promise.resolve();
      return method === 'canPlayType' ? '' : true;
    };
  }

  return element;
}

export function createAdapter(options: AdapterOptions): MrAdapter {
  const { root, canvasContainer, state, storage, log } = options;
  const adapter: MrAdapter = {
    root,
    canvasContainer,
    viewport(): MrViewport {
      const width = Math.max(1, Math.round(root.clientWidth || window.innerWidth));
      const height = Math.max(1, Math.round(root.clientHeight || window.innerHeight));
      return { width, height, dpr: window.devicePixelRatio || 1 };
    },
    get tempoScriptUrl(): string {
      return options.assets().tempoScriptUrl;
    },
    get skullBinUrl(): string {
      return options.assets().skullBinUrl;
    },
    get workshopBridgeUrl(): string {
      return options.assets().workshopBridgeUrl;
    },
    time(): MrTime {
      return state.time;
    },
    spectrum(): MrSpectrum {
      return state.spectrum;
    },
    song(): MrSong | null {
      return state.song;
    },
    lyrics(): MrLyrics | null {
      return state.lyrics;
    },
    storage,
    log
  };
  return adapter;
}

/** 把我们的 `MrLine[]` 规格翻成移植层认的行数组（P2 再按解析器形状对齐）。 */
export function linesToPortShape(lines: readonly MrLine[]): unknown[] {
  return lines.map((line) => ({
    start: line.start,
    end: line.end,
    text: line.text,
    chars: line.chars.map((char) => ({ c: char.char, s: char.start, e: char.end })),
    translated: line.translated,
    romanized: line.romanized
  }));
}
