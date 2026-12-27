/** KRC 歌词解析（纯函数，不碰 document/window）。
 *
 * 实测格式（见 docs/03-M0实测结论.md）：
 *   [total:168829]                        ← 毫秒
 *   [255,706]<0,503,0>傅<503,50,0>梦...    ← [行起点ms, 行时长ms] 后跟若干字标签
 * 字标签：`<字相对行起点的ms, 字时长ms, 保留位>` + 该标签之后的文本。
 * 注意：存在 durMs=0 的字、带尾随空格的文本、文件开头可能有 BOM。
 */
import type { CharFrame, LineFrame, LyricsDoc } from '../shared/types';

const BOM = '\uFEFF';
const LINE_PATTERN = /^\[(\d+),(\d+)\](.*)$/;
const CHAR_PATTERN = /<(\d+),(\d+),(\d+)>([^<]*)/g;
const HEADER_PATTERN = /^\[([a-zA-Z]+):([^\]\r\n]*)\]/;
const TOTAL_KEY = 'total';
const LANGUAGE_KEY = 'language';

/** `[language:base64]` 解出来的一节（宿主约定：type 1 = 翻译，type 0 = 音译） */
interface LanguageSection {
  readonly type: number;
  readonly lines: readonly string[];
}

function decodeBase64Utf8(base64: string): string {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder('utf-8').decode(bytes);
}

/** 取一行的文本。新版 KRC 的 `lyricContent` 每行是一个字符串片段数组
 *  （`[[" "], [" "], ["要是这是场梦"], …]`），旧版是纯字符串；两种都要接受。 */
function lineTextOf(item: unknown): string {
  if (typeof item === 'string') return item;
  if (!Array.isArray(item)) return '';
  return item.filter((part): part is string => typeof part === 'string').join('');
}

/** 把 section 的某个字段规整成「每项一行」；不是数组返回 null。
 *  保留空行（含只有空格的片段），译文行靠下标与正文行对齐。 */
function asLineArray(value: unknown): readonly string[] | null {
  if (!Array.isArray(value)) return null;
  return value.map(lineTextOf);
}

/** 从未知结构里挑出"看起来像行数组"的字段（宿主字段名不稳定，做防御式收窄） */
function pickLinesFromSection(section: unknown): readonly string[] {
  if (typeof section !== 'object' || section === null) return [];
  for (const value of Object.values(section as Record<string, unknown>)) {
    const lines = asLineArray(value);
    if (lines !== null && lines.some((line) => line.trim() !== '')) return lines;
  }
  return [];
}

function parseLanguageSections(encoded: string): readonly LanguageSection[] {
  try {
    const parsed: unknown = JSON.parse(decodeBase64Utf8(encoded));
    if (typeof parsed !== 'object' || parsed === null) return [];
    const content = (parsed as Record<string, unknown>)['content'];
    if (!Array.isArray(content)) return [];
    const sections: LanguageSection[] = [];
    for (const raw of content) {
      if (typeof raw !== 'object' || raw === null) continue;
      const type = Number((raw as Record<string, unknown>)['type']);
      sections.push({
        type: Number.isFinite(type) ? type : -1,
        lines: pickLinesFromSection(raw)
      });
    }
    return sections;
  } catch {
    return [];
  }
}

function parseChars(body: string, lineStartMs: number): CharFrame[] {
  const chars: CharFrame[] = [];
  CHAR_PATTERN.lastIndex = 0;
  let match = CHAR_PATTERN.exec(body);
  while (match !== null) {
    const relativeStart = Number(match[1]);
    const duration = Number(match[2]);
    const text = match[4] ?? '';
    if (text !== '') {
      const startMs = lineStartMs + relativeStart;
      chars.push({ text, startMs, endMs: startMs + Math.max(0, duration) });
    }
    match = CHAR_PATTERN.exec(body);
  }
  return chars;
}

function joinChars(chars: readonly CharFrame[]): string {
  return chars.map((char) => char.text).join('').trimEnd();
}

/** 解析 KRC 明文 */
export function parseKrc(text: string, hash: string): LyricsDoc {
  const normalized = text.startsWith(BOM) ? text.slice(BOM.length) : text;
  const rawLines = normalized.split(/\r?\n/);

  let totalMs: number | null = null;
  let encodedLanguage: string | null = null;
  const drafts: { startMs: number; endMs: number; chars: readonly CharFrame[] }[] = [];

  for (const rawLine of rawLines) {
    const headerMatch = HEADER_PATTERN.exec(rawLine);
    if (headerMatch !== null && !LINE_PATTERN.test(rawLine)) {
      const key = (headerMatch[1] ?? '').toLowerCase();
      const value = headerMatch[2] ?? '';
      if (key === TOTAL_KEY) {
        const parsedTotal = Number(value);
        if (Number.isFinite(parsedTotal) && parsedTotal > 0) totalMs = parsedTotal;
      } else if (key === LANGUAGE_KEY && value !== '') {
        encodedLanguage = value;
      }
      continue;
    }

    const lineMatch = LINE_PATTERN.exec(rawLine);
    if (lineMatch === null) continue;
    const startMs = Number(lineMatch[1]);
    const durationMs = Number(lineMatch[2]);
    if (!Number.isFinite(startMs) || !Number.isFinite(durationMs)) continue;
    const chars = parseChars(lineMatch[3] ?? '', startMs);
    drafts.push({ startMs, endMs: startMs + Math.max(0, durationMs), chars });
  }

  const sections = encodedLanguage === null ? [] : parseLanguageSections(encodedLanguage);
  const translationSection = sections.find((section) => section.type === 1);
  const translations = translationSection?.lines ?? [];

  const lines: LineFrame[] = drafts.map((draft, index) => {
    /* 新版 KRC 的无译文行是 `[" "]`（join 后只剩空白），按"没有译文"处理 */
    const translated = (translations[index] ?? '').trim();
    return {
      index,
      startMs: draft.startMs,
      endMs: draft.endMs,
      text: joinChars(draft.chars),
      chars: draft.chars,
      ...(translated !== '' ? { translated } : {})
    };
  });

  return {
    hash,
    lines,
    totalMs,
    hasTranslation: lines.some((line) => line.translated !== undefined),
    source: 'krc'
  };
}
