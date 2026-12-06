/**
 * 整曲节拍分析（纯计算，不碰任何 Web API）。
 *
 * 算法与参数按 Mineradio 的离线分析 1:1 移植（见 `docs/specs/Mineradio-1to1-规格.md` §1.3–§1.8）：
 *   分频 PCM → 10ms 帧化能量 → 仅低频取正起音 → 自适应阈值峰值检测
 *   → p75/p92 归一强度 → 鼓点判定 → 强拍网格锁（含 ghost 补拍）
 *
 * 与上游的差异只有三处（都不影响观感）：
 *   1. 输入是已经分好频的四条 PCM 声道（分频在 `probe/audio-analysis` 里用 OfflineAudioContext 做）；
 *   2. BPM 走本地网格锁路径（`tempoSource='local'`），music-tempo worker 后续再接；
 *   3. `analysisProfile` 的"日落大道"特调不移植（只保留默认路径）。
 *
 * 时间单位：内部按秒算（与规格一致），对外统一暴露 `atMs` 给渲染层。
 */

/** 四条频段的 10ms 帧 RMS 能量包络（分频与帧化在 `probe/audio-analysis` 完成） */
export interface BandEnergy {
  /** 低频 / 底鼓 38–155Hz */
  readonly low: Float32Array;
  /** 中低 / 军鼓 130–420Hz */
  readonly body: Float32Array;
  /** 人声 420–2600Hz */
  readonly vocal: Float32Array;
  /** 高频 / 踩镲 1800–9000Hz */
  readonly snap: Float32Array;
}

export interface AnalyzeBeatsInput {
  readonly hash: string;
  readonly durationSec: number;
  readonly bands: BandEnergy;
}

/** 音色分类：与上游一致（snap/body/deep/mixed） */
export type BeatTone = 'snap' | 'body' | 'deep' | 'mixed';

export interface AnalyzedBeat {
  readonly atMs: number;
  /** 秒，便于与规格公式对照 */
  readonly time: number;
  /** 0.18–1 */
  readonly strength: number;
  /** 0.22–1 */
  readonly confidence: number;
  /** 是否驱动脉冲 */
  readonly primary: boolean;
  /** 是否驱动镜头 */
  readonly camera: boolean;
  readonly tone: BeatTone | 'grid';
  /** 归一化低频占比 0–1 */
  readonly low: number;
  readonly body: number;
  readonly snap: number;
  /** 0.25–1 */
  readonly mass: number;
  /** 0.08–1 */
  readonly sharpness: number;
  /** 序号（供 combo/相位使用） */
  readonly index: number;
  /** 网格补出来的合成拍 */
  readonly ghost: boolean;
}

export interface BeatMap {
  readonly hash: string;
  /** 网格步长（秒）：0 表示没锁上 */
  readonly gridStepSec: number;
  readonly gridStepMs: number;
  /** 全部候选鼓点（按时间升序） */
  readonly beats: readonly AnalyzedBeat[];
  /** 驱动镜头的拍（网格锁后可能含 ghost） */
  readonly cameraBeats: readonly AnalyzedBeat[];
  /** 驱动脉冲的拍 */
  readonly pulseBeats: readonly AnalyzedBeat[];
  readonly durationSec: number;
  readonly tempoSource: 'local' | 'music-tempo';
  readonly stats: BeatMapStats;
}

export interface BeatMapStats {
  readonly frames: number;
  readonly durationMs: number;
  /** 原始峰值数（未做强度/鼓点过滤） */
  readonly peaks: number;
  /** strength>0.55 且 drumLike 的强拍数 */
  readonly strongPeaks: number;
  readonly gridBeats: number;
  readonly ghostBeats: number;
  /** 网格循环的槽位数（标定用） */
  readonly gridSlots: number;
  /** 网格槽位里命中镜头拍的数量 */
  readonly gridCameraHits: number;
  /** 网格槽位里音色不达鼓点而被跳过的数量 */
  readonly gridSkipped: number;
  readonly avgIntervalMs: number;
  /** 标定用：分数与起音的分位 */
  readonly scoreP75: number;
  readonly scoreP92: number;
  readonly onsetP86: number;
  readonly onsetP88: number;
  /** 低频能量参考值 */
  readonly lowRef: number;
}

// ── 规格常量（§1.3–§1.6，与上游一一对应） ───────────────────────────────
/** 帧长 = 采样率 × 10ms（非交叠） */
const FRAME_SEC = 0.010;
/** 自适应阈值窗口 50 帧 = 0.5s */
const PEAK_WINDOW_FRAMES = 50;
/** 峰值最小间隔 12 帧 = 120ms */
const PEAK_MIN_INTERVAL_FRAMES = 12;
const PEAK_STD_FACTOR = 2.35;
const PEAK_ABS_FLOOR = 0.0045;
/** 能量参考分位 */
const ENERGY_REF_PERCENTILE = 0.86;
const ENERGY_REF_FLOOR = 0.0008;
/** 起音参考分位 */
const ONSET_REF_PERCENTILE = 0.88;
const ONSET_REF_FLOOR = 0.00025;
/** 网格间隔过滤窗（秒） */
const GRID_GAP_MIN_SEC = 0.26;
const GRID_GAP_MAX_SEC = 0.86;
/** 网格锁的门槛：步长与强拍数 */
const GRID_LOCK_MIN_SEC = 0.38;
const GRID_LOCK_MAX_SEC = 0.88;
const GRID_LOCK_MIN_STRONG = 4;
/** 网格吸附窗 = min(0.18, 0.30*gridStep) */
const GRID_WINDOW_MAX_SEC = 0.18;
const GRID_WINDOW_RATIO = 0.30;
/** 强拍判定 */
const STRONG_STRENGTH = 0.55;
const PRIMARY_MIN_STRENGTH = 0.42;
const PRIMARY_MIN_STRENGTH_UNLOCKED = 0.58;
const CAMERA_MIN_STRENGTH = 0.42;
/** ghost 补拍常量（§1.6） */
const GHOST_STRENGTH = 0.53;
const GHOST_CONFIDENCE = 0.6;
/** 网格步长至少要有这么多段可用的强拍间隔，否则不锁网格（退回 camera-only） */
const GRID_MIN_GAP_SAMPLES = 4;
/** §1.7 相位校正：bin 宽、最低权重占比、归零阈值 */
const PHASE_BIN_SEC = 0.025;
const PHASE_MIN_WEIGHT_RATIO = 0.26;
const PHASE_ZERO_SEC = 0.045;

/**
 * 主入口：四条频段 PCM → 卡点表。
 * 复杂度 O(n)，n = 帧数（3 分钟歌 ≈ 18000 帧），跑完十几毫秒。
 */
/** 峰值检测出来的原始拍（`primary`/`camera` 会被后续步骤就地收紧） */
interface RawBeat {
  time: number;
  strength: number;
  confidence: number;
  primary: boolean;
  camera: boolean;
  tone: BeatTone;
  low: number;
  body: number;
  snap: number;
  mass: number;
  sharpness: number;
}

export function analyzeBeats(input: AnalyzeBeatsInput): BeatMap {
  const { hash, durationSec } = input;
  const hopMs = FRAME_SEC * 1000;

  const lowEnergy = input.bands.low;
  const bodyEnergy = input.bands.body;
  const vocalEnergy = input.bands.vocal;
  const snapEnergy = input.bands.snap;
  const nFrames = Math.min(lowEnergy.length, bodyEnergy.length, vocalEnergy.length, snapEnergy.length);

  if (nFrames < PEAK_WINDOW_FRAMES + 8) {
    return emptyMap(hash, durationSec, nFrames);
  }

  // §1.3 分位参考
  const lowRef = Math.max(ENERGY_REF_FLOOR, percentile(lowEnergy, ENERGY_REF_PERCENTILE));
  const bodyRef = Math.max(ENERGY_REF_FLOOR, percentile(bodyEnergy, ENERGY_REF_PERCENTILE));
  const vocalRef = Math.max(ENERGY_REF_FLOOR, percentile(vocalEnergy, ENERGY_REF_PERCENTILE));
  const snapRef = Math.max(ENERGY_REF_FLOOR, percentile(snapEnergy, ENERGY_REF_PERCENTILE));

  // 只对低频取正起音（上游的关键选择：鼓点判据来自底鼓而不是全频段能量）
  const onset = new Float32Array(nFrames);
  for (let f = 1; f < nFrames; f += 1) {
    onset[f] = Math.max(0, (lowEnergy[f] ?? 0) - (lowEnergy[f - 1] ?? 0));
  }
  const lowOnsetRef = Math.max(ONSET_REF_FLOOR, percentile(onset, ONSET_REF_PERCENTILE));
  // 起音参考值只用于开发期标定输出（不参与判定，与上游一致：判定用局部阈值）

  // §1.4 自适应阈值峰值检测
  const kickFrames: number[] = [];
  const scores: number[] = [];
  const tonesLow: number[] = [];
  const tonesBody: number[] = [];
  const tonesVocal: number[] = [];
  const tonesSnap: number[] = [];
  let lastKickFrame = -PEAK_WINDOW_FRAMES;

  for (let f = PEAK_WINDOW_FRAMES; f < nFrames - 5; f += 1) {
    let sum = 0;
    let sumSq = 0;
    for (let k = f - PEAK_WINDOW_FRAMES; k < f; k += 1) {
      const value = onset[k] ?? 0;
      sum += value;
      sumSq += value * value;
    }
    const mean = sum / PEAK_WINDOW_FRAMES;
    const std = Math.sqrt(Math.max(0, sumSq / PEAK_WINDOW_FRAMES - mean * mean));
    const thresh = mean + std * PEAK_STD_FACTOR + PEAK_ABS_FLOOR;
    const current = onset[f] ?? 0;
    if (current <= thresh) continue;
    if (current <= (onset[f - 1] ?? 0) || current < (onset[f + 1] ?? 0)) continue;
    if (f - lastKickFrame < PEAK_MIN_INTERVAL_FRAMES) continue;

    lastKickFrame = f;
    scores.push((current - thresh) / Math.max(0.006, std + mean * 0.35));
    kickFrames.push(f);
    tonesLow.push(Math.min(2, bandAt(lowEnergy, f) / lowRef));
    tonesBody.push(Math.min(2, bandAt(bodyEnergy, f) / bodyRef));
    tonesVocal.push(Math.min(2, bandAt(vocalEnergy, f) / vocalRef));
    tonesSnap.push(Math.min(2, bandAt(snapEnergy, f) / snapRef));
  }

  // §1.5 强度 / 鼓点判定
  const scoreP75 = percentile(scores, 0.75);
  const scoreP92 = percentile(scores, 0.92);
  const scoreSpan = Math.max(0.001, scoreP92 - scoreP75 * 0.36);

  const rawBeats: RawBeat[] = [];
  const strongTimes: number[] = [];
  for (let i = 0; i < kickFrames.length; i += 1) {
    const frame = kickFrames[i] ?? 0;
    const score = scores[i] ?? 0;
    const lowTone = tonesLow[i] ?? 0;
    const bodyTone = tonesBody[i] ?? 0;
    const vocalTone = tonesVocal[i] ?? 0;
    const snapTone = tonesSnap[i] ?? 0;

    const strength = clamp((score - scoreP75 * 0.36) / scoreSpan, 0.18, 1);
    const confidence = clamp(score / Math.max(0.001, scoreP92), 0.22, 1);
    const lowDominance = lowTone / Math.max(0.001, vocalTone * 0.84 + bodyTone * 0.36 + snapTone * 0.1);
    const toneTotal = Math.max(0.001, lowTone + bodyTone * 0.72 + snapTone * 0.58);
    const lowMix = lowTone / toneTotal;
    const bodyMix = (bodyTone * 0.72) / toneTotal;
    const snapMix = (snapTone * 0.58) / toneTotal;
    const drumLike = lowTone > 0.38 && (lowMix > 0.42 || lowDominance > 0.72);
    const tone: BeatTone =
      snapMix > 0.34 && snapTone > 0.55 ? 'snap' : bodyMix > 0.36 && bodyTone > 0.55 ? 'body' : lowMix > 0.55 ? 'deep' : 'mixed';

    const time = frame * FRAME_SEC;
    if (strength > STRONG_STRENGTH && drumLike) strongTimes.push(time);

    rawBeats.push({
      time,
      strength,
      confidence,
      tone,
      low: lowMix,
      body: bodyMix,
      snap: snapMix,
      mass: clamp(lowMix * 0.72 + bodyMix * 0.36 + strength * 0.2, 0.25, 1),
      sharpness: clamp(snapMix * 1.55 + strength * 0.1, 0.08, 1),
      primary: drumLike && strength >= 0.5,
      camera: drumLike && strength >= CAMERA_MIN_STRENGTH
    });
  }

  // §1.6 网格锁
  // 网格步长：优先用强拍间隔的中位数；强拍间隔不足 4 段时说明这首歌的强拍太稀疏，
  // 本地网格不可靠（实测会出现 130+ 个假 ghost），此时不锁网格、直接用 camera-only。
  const gaps = collectGaps(strongTimes);
  const hasGrid = gaps.length >= GRID_MIN_GAP_SAMPLES;
  const stepSource = hasGrid ? gaps : collectGaps(rawBeats.filter((beat) => beat.camera).map((beat) => beat.time));
  stepSource.sort((a, b) => a - b);
  const gridStep = hasGrid && stepSource.length > 0 ? stepSource[Math.floor(stepSource.length * 0.5)] ?? 0 : 0;
  /** 相位校正后的网格起点（秒）；-1 表示没有可用相位 */
  const gridAnchor = gridStep > 0 ? correctGridPhase(rawBeats, gridStep, durationSec) : -1;

  // 逐拍的 primary 收紧（网格对齐的拍门槛更低）
  for (let i = 0; i < rawBeats.length; i += 1) {
    const beat = rawBeats[i];
    if (beat === undefined) continue;
    const previous = rawBeats[i - 1];
    const next = rawBeats[i + 1];
    const prevGap = previous === undefined ? gridStep : beat.time - previous.time;
    const nextGap = next === undefined ? gridStep : next.time - beat.time;
    const gridLike =
      gridStep > 0 && (Math.abs(prevGap - gridStep) < gridStep * 0.32 || Math.abs(nextGap - gridStep) < gridStep * 0.32);
    beat.primary = beat.camera && beat.strength >= (gridLike ? PRIMARY_MIN_STRENGTH : PRIMARY_MIN_STRENGTH_UNLOCKED);
  }

  let beats: AnalyzedBeat[] = rawBeats.map((beat, index) => toAnalyzed(beat, index));
  let cameraBeats: AnalyzedBeat[] = beats.filter((beat) => beat.camera);
  let ghostBeats = 0;
  let gridCameraHits = 0;
  let gridSkipped = 0;
  let gridSlots = 0;

  if (hasGrid && gridStep >= GRID_LOCK_MIN_SEC && gridStep <= GRID_LOCK_MAX_SEC && strongTimes.length >= GRID_LOCK_MIN_STRONG) {
    const locked: AnalyzedBeat[] = [];
    const windowSec = Math.min(GRID_WINDOW_MAX_SEC, GRID_WINDOW_RATIO * gridStep);
    let anchor = gridAnchor >= 0 ? gridAnchor : strongTimes[0] ?? 0;
    while (anchor - gridStep > 0.2) anchor -= gridStep;

    for (let gt = anchor; gt < durationSec - 0.05; gt += gridStep) {
      gridSlots += 1;
      const best = nearestBeat(beats, gt, windowSec);
      if (best !== null && best.camera) {
        gridCameraHits += 1;
        locked.push({
          ...best,
          primary: true,
          strength: Math.max(best.strength, 0.54),
          confidence: Math.max(best.confidence, 0.58),
          index: locked.length
        });
        continue;
      }
      // 该格没有镜头拍：在网格点上重新量一遍音色，够"鼓感"才补一个 ghost 拍
      const frame = Math.min(nFrames - 1, Math.max(0, Math.round(gt / FRAME_SEC)));
      const lowTone = Math.min(2, bandAt(lowEnergy, frame) / lowRef);
      const bodyTone = Math.min(2, bandAt(bodyEnergy, frame) / bodyRef);
      const vocalTone = Math.min(2, bandAt(vocalEnergy, frame) / vocalRef);
      const snapTone = Math.min(2, bandAt(snapEnergy, frame) / snapRef);
      const lowDominance = lowTone / Math.max(0.001, vocalTone * 0.84 + bodyTone * 0.36 + snapTone * 0.1);
      const toneTotal = Math.max(0.001, lowTone + bodyTone * 0.72 + snapTone * 0.58);
      const lowMix = lowTone / toneTotal;
      const bodyMix = (bodyTone * 0.72) / toneTotal;
      const snapMix = (snapTone * 0.58) / toneTotal;
      if (lowTone <= 0.38 || (lowMix <= 0.42 && lowDominance <= 0.72)) {
        gridSkipped += 1;
        continue;
      }
      ghostBeats += 1;
      locked.push({
        atMs: Math.round(gt * 1000),
        time: gt,
        strength: GHOST_STRENGTH,
        confidence: GHOST_CONFIDENCE,
        primary: true,
        camera: true,
        tone: 'grid',
        low: lowMix,
        body: bodyMix,
        snap: snapMix,
        mass: clamp(lowMix * 0.72 + bodyMix * 0.36 + 0.16, 0.35, 0.82),
        sharpness: clamp(snapMix * 1.25, 0.08, 0.65),
        index: locked.length,
        ghost: true
      });
    }

    if (locked.length > 0) {
      beats = locked.sort((a, b) => a.time - b.time).map((beat, index) => ({ ...beat, index }));
      cameraBeats = beats;
    }
  }

  // §1.8 脉冲表：primary/camera 且 (strength≥0.38 或 impact≥0.20)
  const pulseBeats = beats.filter((beat) => (beat.primary || beat.camera) && beat.strength >= 0.38);

  let intervalSum = 0;
  for (let i = 1; i < beats.length; i += 1) {
    intervalSum += (beats[i]?.atMs ?? 0) - (beats[i - 1]?.atMs ?? 0);
  }

  return {
    hash,
    gridStepSec: gridStep,
    gridStepMs: Math.round(gridStep * 1000),
    beats,
    cameraBeats,
    pulseBeats,
    durationSec,
    tempoSource: 'local',
    stats: {
      frames: nFrames,
      durationMs: Math.round(nFrames * hopMs),
      peaks: rawBeats.length,
      strongPeaks: strongTimes.length,
      gridBeats: cameraBeats.length,
      ghostBeats,
      gridSlots,
      gridCameraHits,
      gridSkipped,
      avgIntervalMs: beats.length > 1 ? Math.round(intervalSum / (beats.length - 1)) : 0,
      scoreP75: round3(scoreP75),
      scoreP92: round3(scoreP92),
      onsetP86: round3(percentile(lowEnergy, ENERGY_REF_PERCENTILE)),
      onsetP88: round3(lowOnsetRef),
      lowRef: round3(lowRef)
    }
  };
}

/** 相邻拍间隔，只保留落在 [GRID_GAP_MIN_SEC, GRID_GAP_MAX_SEC] 内的段（§1.6） */
function collectGaps(times: readonly number[]): number[] {
  const gaps: number[] = [];
  for (let i = 1; i < times.length; i += 1) {
    const gap = (times[i] ?? 0) - (times[i - 1] ?? 0);
    if (gap >= GRID_GAP_MIN_SEC && gap <= GRID_GAP_MAX_SEC) gaps.push(gap);
  }
  return gaps;
}

/**
 * §1.7 相位校正：以 0.025s 为 bin 对"每个拍相对网格的相位"投票，返回网格起点（秒）。
 * 返回 -1 表示没有足够集中的相位——此时调用方应退回 camera-only，不要凭空铺网格。
 */
function correctGridPhase(beats: readonly RawBeat[], gridStep: number, durationSec: number): number {
  if (beats.length === 0 || gridStep <= 0 || durationSec <= 0) return -1;
  const maxOffset = Math.min(0.26, Math.max(0.12, 0.58 * gridStep));
  const binCount = Math.max(1, Math.round((maxOffset * 2) / PHASE_BIN_SEC));
  const weights = new Array<number>(binCount + 1).fill(0);
  let total = 0;

  for (const beat of beats) {
    if (beat.time < 0 || beat.time > durationSec) continue;
    let weight = 0.2 + beat.strength * beat.strength * 1.35;
    weight *= 0.82 + 0.42 * beat.mass;
    if (beat.primary) weight *= 1.35;
    if (beat.camera) weight *= 1.18;
    total += weight;

    let phase = beat.time % gridStep;
    if (phase > gridStep * 0.5) phase -= gridStep;
    if (Math.abs(phase) > maxOffset) continue;
    const bin = clamp(Math.round((phase + maxOffset) / PHASE_BIN_SEC), 0, binCount);
    const local = Math.abs(phase) < PHASE_BIN_SEC ? weight * 0.72 : weight;
    weights[bin] = (weights[bin] ?? 0) + local;
  }

  if (total <= 0) return -1;

  let bestBin = -1;
  let bestScore = -1;
  for (let bin = 0; bin < weights.length; bin += 1) {
    const own = weights[bin] ?? 0;
    const neighbours = (weights[bin - 1] ?? 0) * 0.72 + (weights[bin + 1] ?? 0) * 0.72;
    const score = own + neighbours;
    if (score > bestScore) {
      bestScore = score;
      bestBin = bin;
    }
  }

  if (bestBin < 0 || bestScore < PHASE_MIN_WEIGHT_RATIO * total) return -1;

  const raw = -maxOffset + bestBin * PHASE_BIN_SEC;
  const offset = Math.abs(raw) < PHASE_ZERO_SEC ? 0 : raw;
  let anchor = offset % gridStep;
  if (anchor < 0) anchor += gridStep;
  return anchor;
}

function toAnalyzed(beat: {
  time: number;
  strength: number;
  confidence: number;
  primary: boolean;
  camera: boolean;
  tone: BeatTone;
  low: number;
  body: number;
  snap: number;
  mass: number;
  sharpness: number;
}, index: number): AnalyzedBeat {
  return {
    atMs: Math.round(beat.time * 1000),
    time: beat.time,
    strength: beat.strength,
    confidence: beat.confidence,
    primary: beat.primary,
    camera: beat.camera,
    tone: beat.tone,
    low: beat.low,
    body: beat.body,
    snap: beat.snap,
    mass: beat.mass,
    sharpness: beat.sharpness,
    index,
    ghost: false
  };
}

function nearestBeat(beats: readonly AnalyzedBeat[], time: number, windowSec: number): AnalyzedBeat | null {
  let best: AnalyzedBeat | null = null;
  let bestDelta = windowSec;
  for (const beat of beats) {
    const delta = Math.abs(beat.time - time);
    if (delta < bestDelta) {
      best = beat;
      bestDelta = delta;
    }
  }
  return best;
}

/** 三帧加权平滑（边界钳制），规格 §1.3 */
function bandAt(values: Float32Array, frame: number): number {
  const previous = values[Math.max(0, frame - 1)] ?? 0;
  const current = values[Math.max(0, Math.min(values.length - 1, frame))] ?? 0;
  const next = values[Math.min(values.length - 1, frame + 1)] ?? 0;
  return (previous + 2 * current + next) * 0.25;
}

function emptyMap(hash: string, durationSec: number, frames: number): BeatMap {
  return {
    hash,
    gridStepSec: 0,
    gridStepMs: 0,
    beats: [],
    cameraBeats: [],
    pulseBeats: [],
    durationSec,
    tempoSource: 'local',
    stats: {
      frames,
      durationMs: Math.round(frames * FRAME_SEC * 1000),
      peaks: 0,
      strongPeaks: 0,
      gridBeats: 0,
      ghostBeats: 0,
      gridSlots: 0,
      gridCameraHits: 0,
      gridSkipped: 0,
      avgIntervalMs: 0,
      scoreP75: 0,
      scoreP92: 0,
      onsetP86: 0,
      onsetP88: 0,
      lowRef: 0
    }
  };
}

/** 百分位（`sorted[floor(len*p)]`，与规格一致） */
export function percentile(values: ArrayLike<number>, p: number): number {
  if (values.length === 0) return 0;
  const sorted = Array.from(values).sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.floor(sorted.length * p)));
  return sorted[index] ?? 0;
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

/** 二分查找：返回 ≤ positionMs 的最后一个卡点下标，没有则 -1 */
export function beatIndexAt(map: BeatMap, positionMs: number): number {
  const beats = map.beats;
  let low = 0;
  let high = beats.length - 1;
  let found = -1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const at = beats[mid]?.atMs ?? 0;
    if (at <= positionMs) {
      found = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return found;
}

/** 开发期摘要 */
export function describeBeatMap(map: BeatMap): string {
  const stats = map.stats;
  return (
    `beatmap ${String(map.beats.length)} beats · grid ${String(map.gridStepMs)}ms` +
    ` · avg ${String(stats.avgIntervalMs)}ms · strong ${String(stats.strongPeaks)}` +
    ` · ghost ${String(stats.ghostBeats)}/${String(stats.gridSlots)} · cam ${String(stats.gridCameraHits)}` +
    ` · skip ${String(stats.gridSkipped)} · p75/p92 ${stats.scoreP75}/${stats.scoreP92}`
  );
}
