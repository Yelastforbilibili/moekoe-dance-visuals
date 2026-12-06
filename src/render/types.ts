/** 渲染层与逻辑层的唯一契约。
 *
 * 铁律（docs/02-架构设计.md §3）：`render/*` 只能读 FrameState，绝不反向查询 DOM/时钟/歌词源。
 */
import type { LyricsDoc, SongRef } from '../shared/types';
import type { DisplayMode, HighlightMode } from '../shared/settings';
import type { BeatSample } from '../core/beat-runtime';

export interface Viewport {
  readonly width: number;
  readonly height: number;
  readonly dpr: number;
}

/** 每帧输入（由 Session 计算一次，所有图层共享） */
export interface FrameState {
  /** 播放位置（毫秒，已含时钟外推） */
  readonly positionMs: number;
  readonly durationMs: number;
  readonly playing: boolean;
  /** 当前行下标；-1 = 前奏/无歌词 */
  readonly lineIndex: number;
  readonly lineCount: number;
  /** 当前字下标与字内比例（用于逐字擦除前沿） */
  readonly charIndex: number;
  readonly charRatio: number;
  readonly progress01: number;
  readonly displayMode: DisplayMode;
  readonly highlightMode: HighlightMode;
  /** 宿主全屏歌词字号（px）；渲染层按它缩放字形 */
  readonly hostFontSizePx: number;
  /** 节拍量（脉冲/冲击/低频/摆头），由 BeatRuntime 计算 */
  readonly beat: BeatSample;
  readonly viewport: Viewport;
  /** 与 rAF 同源的时间戳（毫秒），供动画用 */
  readonly nowMs: number;
}

/** 渲染后端：`gl` 为主，`css` 为兜底（WebGL 不可用时） */
export interface RenderBackend {
  readonly kind: 'gl' | 'css';
  mount(host: HTMLElement): void;
  setLyrics(doc: LyricsDoc | null): void;
  setSong(song: SongRef | null): void;
  resize(viewport: Viewport): void;
  render(frame: FrameState): void;
  dispose(): void;
}
