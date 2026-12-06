/** 主世界音频探针：截获宿主用 `new Audio()` 创建的播放器元素。
 *
 * 为什么必须这样做：宿主把 `<audio>` 创建在内存里（从不插入 DOM），
 * 而且进度/逐字信号只有 5Hz、系统性滞后 140~280ms（docs/03-M0实测结论.md §3）。
 * 只有 `Audio.currentTime` 是精确真值。
 *
 * 风险控制：只用 Proxy 观察构造，不修改实例原型、不改写任何宿主行为；
 * dispose() 会把 `window.Audio` 还原成原始构造器。
 */
import { warn } from '../shared/diagnostics';
import type { AudioTruth } from '../shared/types';

export type AudioChangeKind = 'metadata' | 'play' | 'pause' | 'emptied' | 'ended';

export type AudioChangeListener = (kind: AudioChangeKind, truth: AudioTruth | null) => void;

export interface AudioProbe {
  /** 当前是否已捕获到播放器元素 */
  readonly captured: boolean;
  /** 同步真值快照；未捕获或不可用时返回 null */
  truth(): AudioTruth | null;
  /** 截获到的播放元素本身（P3 音频桥要用它建 MediaElementSource） */
  element(): HTMLAudioElement | null;
  onChange(listener: AudioChangeListener): () => void;
  dispose(): void;
}

const AUDIO_EVENTS: readonly { readonly event: string; readonly kind: AudioChangeKind }[] = [
  { event: 'loadedmetadata', kind: 'metadata' },
  { event: 'durationchange', kind: 'metadata' },
  { event: 'play', kind: 'play' },
  { event: 'pause', kind: 'pause' },
  { event: 'emptied', kind: 'emptied' },
  { event: 'ended', kind: 'ended' }
];

/** `Audio` 是全局构造器，不属于 Window 类型；用窄接口做写入/还原 */
interface AudioHost {
  Audio: typeof Audio;
}

/** HTMLMediaElement.prototype 的窄接口（只碰 play，其余不动） */
interface MediaProto {
  play: () => Promise<void>;
}

function snapshot(element: HTMLAudioElement | null): AudioTruth | null {
  if (element === null) return null;
  const positionSeconds = element.currentTime;
  const durationSeconds = element.duration;
  if (!Number.isFinite(positionSeconds)) return null;
  return {
    positionMs: Math.max(0, positionSeconds * 1000),
    durationMs: Number.isFinite(durationSeconds) ? Math.max(0, durationSeconds * 1000) : 0,
    paused: element.paused,
    readyState: element.readyState
  };
}

/** 安装探针；返回的 probe 必须 dispose */
export function installAudioProbe(target: Window): AudioProbe {
  const host = target as unknown as AudioHost;
  const original = host.Audio;
  const listeners = new Set<AudioChangeListener>();
  let element: HTMLAudioElement | null = null;
  let boundCleanup: (() => void) | null = null;
  let disposed = false;

  const emit = (kind: AudioChangeKind): void => {
    const truth = snapshot(element);
    for (const listener of listeners) {
      try {
        listener(kind, truth);
      } catch (error) {
        warn('audioProbe.listener', error);
      }
    }
  };

  const bind = (audio: HTMLAudioElement): void => {
    boundCleanup?.();
    element = audio;
    const handlers: { type: string; run: () => void }[] = [];
    for (const { event, kind } of AUDIO_EVENTS) {
      const run = (): void => emit(kind);
      audio.addEventListener(event, run);
      handlers.push({ type: event, run });
    }
    boundCleanup = () => {
      for (const handler of handlers) audio.removeEventListener(handler.type, handler.run);
      handlers.length = 0;
    };
    emit('metadata');
  };

  // 用 Proxy 观察构造：宿主拿到的仍是真正的 Audio 实例
  const proxied: typeof Audio = new Proxy(original, {
    construct(constructor: typeof Audio, args: unknown[], newTarget: Function): HTMLAudioElement {
      const instance = Reflect.construct(constructor, args, newTarget) as HTMLAudioElement;
      try {
        bind(instance);
      } catch (error) {
        warn('audioProbe.bind', error);
      }
      return instance;
    }
  });

  try {
    Object.defineProperty(host, 'Audio', {
      configurable: true,
      writable: true,
      value: proxied
    });
  } catch (error) {
    warn('audioProbe.install', error);
  }

  // 第二道保险：有些宿主（或其它扩展）会在我们之后替换 `window.Audio`，
  // 使"构造时捕获"漏掉真正的播放器；改为在首次 play() 时补绑，确保一定跟住播放元素。
  const mediaProto = (target as unknown as { HTMLMediaElement?: { prototype: MediaProto } }).HTMLMediaElement
    ?.prototype;
  const originalPlay = mediaProto?.play;
  const patchedPlay =
    mediaProto === undefined || typeof originalPlay !== 'function'
      ? null
      : function patchedPlay(this: HTMLAudioElement): Promise<void> {
          try {
            if (element !== this) bind(this);
          } catch (error) {
            warn('audioProbe.bindOnPlay', error);
          }
          return originalPlay.call(this);
        };
  if (mediaProto !== undefined && patchedPlay !== null) {
    try {
      mediaProto.play = patchedPlay;
    } catch (error) {
      warn('audioProbe.installPlay', error);
    }
  }

  return {
    get captured(): boolean {
      return element !== null;
    },
    truth(): AudioTruth | null {
      return snapshot(element);
    },
    element(): HTMLAudioElement | null {
      return element;
    },
    onChange(listener: AudioChangeListener): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      listeners.clear();
      boundCleanup?.();
      boundCleanup = null;
      try {
        if (host.Audio === proxied) host.Audio = original;
      } catch (error) {
        warn('audioProbe.restore', error);
      }
      try {
        if (mediaProto !== undefined && patchedPlay !== null && mediaProto.play === patchedPlay) {
          mediaProto.play = originalPlay as () => Promise<void>;
        }
      } catch (error) {
        warn('audioProbe.restorePlay', error);
      }
      element = null;
    }
  };
}
