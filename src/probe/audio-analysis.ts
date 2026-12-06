/**
 * 整曲节拍分析的"取音频 + 分频"部分（仅主世界可用：需要 fetch / decodeAudioData / OfflineAudioContext）。
 *
 * 流程与 Mineradio 一致（见 `docs/specs/Mineradio-1to1-规格.md` §1.2–§1.3）：
 *   fetch 音频 → decodeAudioData → 四条带通各渲染一遍（OfflineAudioContext，HP Q0.85 → LP Q0.9）
 *   → 频段 PCM 立刻压成 10ms 帧 RMS 能量后丢弃（避免几十 MB 的 PCM 常驻）
 *   → 交给 `core/beat-map` 做起音/阈值/网格锁。
 *
 * 渲染与帧化是同步的（OfflineAudioContext.startRendering 本身跑在音频线程），
 * 四条频段之间各让出一次主线程，保证 120fps 的主循环不被打断。
 */

import { analyzeBeats, type BandEnergy, type BeatMap } from '../core/beat-map.js';

export { beatIndexAt, describeBeatMap } from '../core/beat-map.js';
import { warn } from '../shared/diagnostics.js';
import type { AudioTruth } from '../shared/types.js';

/** 帧长 10ms（与 core/beat-map 的 FRAME_SEC 必须一致） */
const FRAME_SEC = 0.01;
/** 超过这个长度的歌只分析前 12 分钟（正常歌曲远小于此） */
const MAX_ANALYZE_MS = 12 * 60 * 1000;

/** 四条频段的带通边界（Hz），与上游 §1.2 一致 */
const BANDS = [
  { key: 'low', highpass: 38, lowpass: 155 },
  { key: 'body', highpass: 130, lowpass: 420 },
  { key: 'vocal', highpass: 420, lowpass: 2600 },
  { key: 'snap', highpass: 1800, lowpass: 9000 }
] as const;

const HIGHPASS_Q = 0.85;
const LOWPASS_Q = 0.9;
/**
 * 解码目标采样率：与上游一致用 22.05kHz。
 * 解码路径的采样率决定整首歌常驻内存（195s 单声道 ≈ 17MB，48kHz 则是 37MB），
 * 而节拍分析只看 ≤9kHz 的包络，22.05kHz 完全够用。
 */
const TARGET_RATE = 22050;

export interface AnalyzeSongOptions {
  readonly url: string;
  readonly hash: string;
  readonly durationMs: number;
  readonly signal?: AbortSignal;
  readonly onProgress?: (ratio: number) => void;
}

/**
 * 入口：给定音频直链，产出卡点表。
 * 失败时抛错，由调用方（Session）用 token 守卫 + 诊断记录兜住。
 */
export async function analyzeSongBeats(options: AnalyzeSongOptions): Promise<BeatMap> {
  const { url, hash, signal } = options;
  if (url.length === 0) throw new Error('beat.analyze: empty url');

  options.onProgress?.(0.02);
  const response = await fetch(url, signal === undefined ? undefined : { signal });
  if (!response.ok) throw new Error(`beat.analyze: http ${response.status}`);
  const bytes = await response.arrayBuffer();
  throwIfAborted(signal);
  options.onProgress?.(0.2);

  const decoded = await decodeAudio(bytes);
  throwIfAborted(signal);
  options.onProgress?.(0.3);

  const limitSec = Math.min(decoded.duration, MAX_ANALYZE_MS / 1000);
  const energies: Partial<Record<(typeof BANDS)[number]['key'], Float32Array>> = {};

  for (let i = 0; i < BANDS.length; i += 1) {
    const band = BANDS[i];
    if (band === undefined) continue;
    throwIfAborted(signal);
    const pcm = await renderBand(decoded.buffer, band.highpass, band.lowpass, limitSec);
    energies[band.key] = frameEnergy(pcm, decoded.buffer.sampleRate, limitSec);
    options.onProgress?.(0.3 + ((i + 1) / BANDS.length) * 0.66);
    await yieldToHost();
  }

  const bands: BandEnergy = {
    low: energies.low ?? new Float32Array(0),
    body: energies.body ?? new Float32Array(0),
    vocal: energies.vocal ?? new Float32Array(0),
    snap: energies.snap ?? new Float32Array(0)
  };

  options.onProgress?.(0.97);
  const map = analyzeBeats({ hash, durationSec: limitSec, bands });
  options.onProgress?.(1);
  return map;
}

interface DecodedAudio {
  readonly buffer: AudioBuffer;
  readonly duration: number;
}

/** 解码成 AudioBuffer（临时 OfflineAudioContext 只用于解码，`decodeAudioData` 会顺带重采样到 22.05kHz） */
async function decodeAudio(bytes: ArrayBuffer): Promise<DecodedAudio> {
  const context = new OfflineAudioContext(1, 1, TARGET_RATE);
  const buffer = await context.decodeAudioData(bytes.slice(0));
  return { buffer, duration: buffer.duration };
}

/**
 * 用 OfflineAudioContext 渲染一段带通后的整曲单声道。
 * 与上游一致：`startRendering()` 内部会重采样到目标采样率，我们在原采样率上渲染。
 */
async function renderBand(buffer: AudioBuffer, highpassHz: number, lowpassHz: number, limitSec: number): Promise<Float32Array> {
  const rate = buffer.sampleRate;
  const length = Math.max(1, Math.ceil(Math.min(limitSec, buffer.duration) * rate));
  const context = new OfflineAudioContext(1, length, rate);

  const source = context.createBufferSource();
  source.buffer = buffer;
  source.connect(context.destination);

  // HP → LP 串联到 destination；上游没有增益补偿，这里也不补
  const highpass = context.createBiquadFilter();
  highpass.type = 'highpass';
  highpass.frequency.value = Math.min(highpassHz, rate * 0.45);
  highpass.Q.value = HIGHPASS_Q;

  const lowpass = context.createBiquadFilter();
  lowpass.type = 'lowpass';
  lowpass.frequency.value = Math.min(lowpassHz, rate * 0.45);
  lowpass.Q.value = LOWPASS_Q;

  source.connect(highpass);
  highpass.connect(lowpass);
  lowpass.connect(context.destination);

  source.start(0, 0, Math.min(limitSec, buffer.duration));
  const rendered = await context.startRendering();
  return rendered.getChannelData(0);
}

/** 频段 PCM → 10ms 帧 RMS（与规格 §1.3 的 energy 定义一致） */
function frameEnergy(pcm: Float32Array, sampleRate: number, limitSec: number): Float32Array {
  const winSize = Math.max(1, Math.floor(sampleRate * FRAME_SEC));
  const frames = Math.max(1, Math.min(Math.floor(pcm.length / winSize), Math.floor(limitSec / FRAME_SEC)));
  const out = new Float32Array(frames);
  for (let f = 0; f < frames; f += 1) {
    let sum = 0;
    const base = f * winSize;
    for (let i = 0; i < winSize; i += 1) {
      const value = pcm[base + i] ?? 0;
      sum += value * value;
    }
    out[f] = Math.sqrt(sum / winSize);
  }
  return out;
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) throw new Error('beat.analyze: aborted');
}

function yieldToHost(): Promise<void> {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });
}

/** 把 AudioTruth 里的 duration 转成分析需要的毫秒（缺失时给 0，分析仍会跑） */
export function durationFromTruth(truth: AudioTruth | null): number {
  return truth === null ? 0 : Math.round(truth.durationMs);
}

export function warnAnalyze(label: string, error: unknown): void {
  warn(label, error);
}
