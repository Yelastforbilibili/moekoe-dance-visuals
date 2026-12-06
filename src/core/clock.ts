/** 播放时钟：以探针读到的真值为锚点，帧间只做有上限的线性外推。
 *
 * 时钟纪律（见 docs/02-架构设计.md §4）：
 * - 真值永远来自 `Audio.currentTime`（主世界探针）；
 * - 外推只允许在两次真值之间、且最多 `clockExtrapolateMaxMs`；
 * - 暂停/失联绝不外推。
 */
import { TIMING } from '../shared/constants';

export interface ClockReading {
  /** 估算播放位置（毫秒） */
  readonly positionMs: number;
  /** 本次读数里外推了多少毫秒（0 = 纯真值） */
  readonly extrapolatedMs: number;
  /** 距最近一次真值多少毫秒 */
  readonly sinceTruthMs: number;
  readonly playing: boolean;
  readonly hasTruth: boolean;
}

export type NowFn = () => number;

const defaultNow: NowFn = () => performance.now();

export class TruthClock {
  private readonly now: NowFn;
  private truthPositionMs = 0;
  private truthAtMs = 0;
  private truthPlaying = false;
  private hasTruthFlag = false;

  constructor(now: NowFn = defaultNow) {
    this.now = now;
  }

  /** 写入一次真值（positionMs 来自 Audio.currentTime * 1000） */
  setTruth(positionMs: number, playing: boolean, atMs: number = this.now()): void {
    if (!Number.isFinite(positionMs) || positionMs < 0) return;
    this.truthPositionMs = positionMs;
    this.truthAtMs = atMs;
    this.truthPlaying = playing;
    this.hasTruthFlag = true;
  }

  /** 播放态变化但位置未知时，只更新 playing（外推立即停止） */
  setPlaying(playing: boolean, atMs: number = this.now()): void {
    if (!this.hasTruthFlag) {
      this.truthPlaying = playing;
      return;
    }
    // 先把当前估算位置固化成新真值，避免暂停瞬间跳回旧锚点
    this.truthPositionMs = this.positionMs(atMs);
    this.truthAtMs = atMs;
    this.truthPlaying = playing;
  }

  get playing(): boolean {
    return this.truthPlaying;
  }

  get hasTruth(): boolean {
    return this.hasTruthFlag;
  }

  /** 距最近一次真值的毫秒数 */
  staleMs(atMs: number = this.now()): number {
    return this.hasTruthFlag ? Math.max(0, atMs - this.truthAtMs) : Number.POSITIVE_INFINITY;
  }

  /** 读取当前估算位置 */
  positionMs(atMs: number = this.now()): number {
    if (!this.hasTruthFlag) return 0;
    const elapsed = Math.max(0, atMs - this.truthAtMs);
    if (!this.truthPlaying) return this.truthPositionMs;
    const capped = Math.min(elapsed, TIMING.clockExtrapolateMaxMs);
    return this.truthPositionMs + capped;
  }

  read(atMs: number = this.now()): ClockReading {
    const sinceTruthMs = this.staleMs(atMs);
    const elapsed = this.hasTruthFlag ? Math.max(0, atMs - this.truthAtMs) : 0;
    const extrapolatedMs = this.hasTruthFlag && this.truthPlaying ? Math.min(elapsed, TIMING.clockExtrapolateMaxMs) : 0;
    return {
      positionMs: this.positionMs(atMs),
      extrapolatedMs,
      sinceTruthMs,
      playing: this.truthPlaying,
      hasTruth: this.hasTruthFlag
    };
  }

  reset(): void {
    this.truthPositionMs = 0;
    this.truthAtMs = 0;
    this.truthPlaying = false;
    this.hasTruthFlag = false;
  }
}
