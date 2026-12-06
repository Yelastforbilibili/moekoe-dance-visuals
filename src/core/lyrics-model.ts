/** 歌词模型的查询函数（纯函数，无副作用、不碰 DOM）。 */
import type { LineFrame, LineProgress, LyricsDoc } from '../shared/types';

const clamp01 = (value: number): number => (value < 0 ? 0 : value > 1 ? 1 : value);

/**
 * 二分查找"当前行"下标：返回满足 `line.startMs <= positionMs` 的最后一行。
 * 早于第一行返回 -1。KRC 行起点单调递增，可直接二分。
 */
export function lineIndexAt(doc: LyricsDoc, positionMs: number): number {
  const first = doc.lines[0];
  if (first === undefined || positionMs < first.startMs) return -1;
  let low = 0;
  let high = doc.lines.length - 1;
  let answer = -1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const line = doc.lines[mid];
    if (line === undefined) break;
    if (line.startMs <= positionMs) {
      answer = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return answer;
}

/** 行内进度：当前字下标 + 字内比例 + 整行比例 */
export function lineProgressAt(line: LineFrame, positionMs: number): LineProgress {
  const span = line.endMs - line.startMs;
  const progress01 = span > 0 ? clamp01((positionMs - line.startMs) / span) : positionMs >= line.endMs ? 1 : 0;

  for (let index = line.chars.length - 1; index >= 0; index -= 1) {
    const char = line.chars[index];
    if (char === undefined) continue;
    if (positionMs < char.startMs) continue;
    const charSpan = char.endMs - char.startMs;
    // 零时长字（实测存在）视作瞬时点亮
    const charRatio = charSpan > 0 ? clamp01((positionMs - char.startMs) / charSpan) : 1;
    return { charIndex: index, charRatio, progress01 };
  }
  return { charIndex: -1, charRatio: 0, progress01 };
}

/** 下一行（用于入场编排），不存在返回 null */
export function nextLine(doc: LyricsDoc, lineIndex: number): LineFrame | null {
  return doc.lines[lineIndex + 1] ?? null;
}

/** 一行到下一行的间隔（毫秒），用于入场/退场时长；末尾行返回 0 */
export function lineGapMs(doc: LyricsDoc, lineIndex: number): number {
  const current = doc.lines[lineIndex];
  const next = doc.lines[lineIndex + 1];
  if (current === undefined || next === undefined) return 0;
  return Math.max(0, next.startMs - current.endMs);
}
