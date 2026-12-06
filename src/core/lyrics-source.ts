/** 歌词获取：hash → `/search/lyric` → `/lyric?fmt=krc&decode=true` → 解析。
 *
 * 端点在 `shared/api.ts` 统一收口；本文件只负责流程与防御式取值。
 */
import {
  KUGOU_ENDPOINTS,
  KUGOU_LYRIC_PARAMS,
  type KugouApiBridge,
  type LyricBody,
  type SearchLyricBody
} from '../shared/api';
import type { LyricsDoc } from '../shared/types';
import { parseKrc } from './krc';

export type LyricsFailureReason = 'no-hash' | 'no-candidate' | 'no-content' | 'empty-parse' | 'request-failed';

export type LyricsLoadResult =
  | { readonly ok: true; readonly doc: LyricsDoc }
  | { readonly ok: false; readonly reason: LyricsFailureReason; readonly detail?: string };

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;
}

function firstCandidate(body: unknown): { id: string; accessKey: string } | null {
  const record = asRecord(body);
  if (record === null) return null;
  const candidates = record['candidates'];
  if (!Array.isArray(candidates)) return null;
  for (const raw of candidates) {
    const candidate = asRecord(raw);
    if (candidate === null) continue;
    const id = candidate['id'];
    const accessKey = candidate['accesskey'];
    const idText = typeof id === 'number' ? String(id) : typeof id === 'string' ? id : '';
    if (idText !== '' && typeof accessKey === 'string' && accessKey !== '') {
      return { id: idText, accessKey };
    }
  }
  return null;
}

function krcText(body: unknown): string | null {
  const record = asRecord(body) as Partial<LyricBody> | null;
  if (record === null) return null;
  const decoded = record.decodeContent;
  if (typeof decoded === 'string' && decoded.trim() !== '') return decoded;
  const raw = record.content;
  if (typeof raw === 'string' && raw.trim() !== '') return raw;
  return null;
}

/** 拉取并解析一首歌的歌词 */
export async function loadLyricsForHash(api: KugouApiBridge, hash: string): Promise<LyricsLoadResult> {
  if (hash === '') return { ok: false, reason: 'no-hash' };

  let searchBody: unknown;
  try {
    const response = await api.request(KUGOU_ENDPOINTS.searchLyric, {
      params: { [KUGOU_LYRIC_PARAMS.hash]: hash }
    });
    searchBody = response.body;
  } catch (error) {
    return { ok: false, reason: 'request-failed', detail: String(error) };
  }

  const candidate = firstCandidate(searchBody as SearchLyricBody);
  if (candidate === null) return { ok: false, reason: 'no-candidate' };

  let lyricBody: unknown;
  try {
    const response = await api.request(KUGOU_ENDPOINTS.lyric, {
      params: {
        [KUGOU_LYRIC_PARAMS.id]: candidate.id,
        [KUGOU_LYRIC_PARAMS.accessKey]: candidate.accessKey,
        [KUGOU_LYRIC_PARAMS.format]: KUGOU_LYRIC_PARAMS.formatKrc,
        [KUGOU_LYRIC_PARAMS.decode]: 'true'
      }
    });
    lyricBody = response.body;
  } catch (error) {
    return { ok: false, reason: 'request-failed', detail: String(error) };
  }

  const text = krcText(lyricBody);
  if (text === null) return { ok: false, reason: 'no-content' };

  const doc = parseKrc(text, hash);
  if (doc.lines.length === 0) return { ok: false, reason: 'empty-parse' };
  return { ok: true, doc };
}
