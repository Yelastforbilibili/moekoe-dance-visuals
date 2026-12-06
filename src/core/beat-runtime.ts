/** 节拍运行时：把"鼓点事件"变成每帧可读的强度曲线。
 *
 * 设计（docs/06-M3设计.md）：
 * - 输入是**离散事件**（`line` 行开始 / `char` 字开始 / `beat` 真实鼓点），
 *   输出是**连续曲线**（指数衰减叠加），渲染层只读 FrameState，不关心事件来源。
 * - 现阶段（M3a）事件来自歌词时间轴（行/字切换）；M3b 接入离线频谱分析后，
 *   `beat` 事件会接管主脉冲，时间轴事件降为"保底"，语义不变。
 * - 纯函数式、零 DOM：可在任意上下文测试。
 */

export type ImpulseKind = 'line' | 'char' | 'beat';

export interface BeatImpulse {
  readonly kind: ImpulseKind;
  /** 触发时的播放位置（毫秒） */
  readonly atMs: number;
  /** 0..1 强度 */
  readonly strength: number;
  /** 摆动方向（+1/-1），用于滚转/摆头交替 */
  readonly sign: number;
}

/** 每帧输出的节拍量（渲染层只读这个） */
export interface BeatSample {
  /** 瞬时脉冲 0..1：字/鼓点刚发生，用来点亮辉光前沿 */
  readonly pulse: number;
  /** 低频冲击 0..1：衰减更慢，用来推镜头 */
  readonly punch: number;
  /** 低频能量 0..1：最慢，用来做背景呼吸 */
  readonly bass: number;
  /** 摆头 -1..1：交替符号，用来做轻微滚转 */
  readonly roll: number;
}

export const BEAT_DECAY_SEC: Readonly<Record<ImpulseKind, number>> = {
  line: 0.34,
  char: 0.2,
  beat: 0.26
};

/** 冲击（punch）用的衰减：比脉冲慢一档 */
const PUNCH_DECAY_SEC = 0.44;
/** 低频能量（bass）的跟随时间常数 */
const BASS_TAU_SEC = 0.55;
/** 事件保留窗口：超过这个"年龄"直接丢弃，避免数组无限增长 */
const KEEP_SEC = 1.6;

const EMPTY_SAMPLE: BeatSample = { pulse: 0, punch: 0, bass: 0, roll: 0 };

export class BeatRuntime {
  private impulses: BeatImpulse[] = [];
  private nextSign = 1;
  private bass = 0;
  private lastMs = 0;

  get size(): number {
    return this.impulses.length;
  }

  /** 记一个事件（同一毫秒内的同 kind 事件只保留最强的那个） */
  trigger(kind: ImpulseKind, atMs: number, strength: number): void {
    const clamped = Math.min(1, Math.max(0, strength));
    if (clamped <= 0) return;
    const last = this.impulses[this.impulses.length - 1];
    if (last !== undefined && last.kind === kind && Math.abs(last.atMs - atMs) < 16) {
      if (clamped <= last.strength) return;
      this.impulses.pop();
    }
    const sign = this.nextSign;
    if (kind !== 'char') this.nextSign = -this.nextSign;
    this.impulses.push({ kind, atMs, strength: clamped, sign });
  }

  reset(): void {
    this.impulses = [];
    this.nextSign = 1;
    this.bass = 0;
    this.lastMs = 0;
  }

  /** 求当前帧的节拍量；`playing=false` 时整体快速收敛到 0（暂停不抖） */
  update(positionMs: number, playing: boolean): BeatSample {
    const dtSec = this.lastMs === 0 ? 0 : Math.min(0.1, Math.max(0, (positionMs - this.lastMs) / 1000));
    this.lastMs = positionMs;

    // 丢弃过期/回退的事件（seek 到前面时旧事件必须失效）
    this.impulses = this.impulses.filter((impulse) => {
      const age = (positionMs - impulse.atMs) / 1000;
      return age >= 0 && age <= KEEP_SEC;
    });

    if (!playing) {
      this.bass = dtSec === 0 ? 0 : this.bass * Math.exp(-dtSec / 0.18);
      if (this.bass < 0.002) this.bass = 0;
      return { pulse: 0, punch: 0, bass: this.bass, roll: this.bass === 0 ? 0 : this.bass * 0.4 };
    }

    let pulse = 0;
    let punch = 0;
    let roll = 0;
    for (const impulse of this.impulses) {
      const ageSec = (positionMs - impulse.atMs) / 1000;
      const decay = Math.exp(-ageSec / BEAT_DECAY_SEC[impulse.kind]);
      const value = impulse.strength * decay;
      if (value > pulse) pulse = value;
      const punchValue = impulse.strength * Math.exp(-ageSec / PUNCH_DECAY_SEC);
      if (punchValue > punch) punch = punchValue;
      roll += impulse.sign * value * (impulse.kind === 'char' ? 0.35 : 1);
    }

    const bassTarget = Math.min(1, punch * 0.9 + pulse * 0.25);
    const alpha = dtSec === 0 ? 1 : 1 - Math.exp(-dtSec / BASS_TAU_SEC);
    this.bass += (bassTarget - this.bass) * alpha;

    return {
      pulse: Math.min(1, pulse),
      punch: Math.min(1, punch),
      bass: Math.min(1, this.bass),
      roll: Math.min(1, Math.max(-1, roll))
    };
  }

  static empty(): BeatSample {
    return EMPTY_SAMPLE;
  }
}
