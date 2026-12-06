/** 宿主歌词设置（只读，用来跟随用户原有偏好）。
 *
 * 宿主结构（docs/01-调研结论.md §3，`FullscreenLyricsSettings.vue` 写入）：
 * `localStorage["fullscreen-lyrics-settings"] = {background, fontSize, align, highlightMode, displayMode}`
 * 任何字段缺失/非法都回落到默认值，绝不因为宿主改了字段就崩。
 */
import { HOST_STORAGE_KEYS } from './constants';
import { warn } from './diagnostics';

export type DisplayMode = 'scroll' | 'single';
export type BackgroundMode = 'on' | 'cover' | 'off';
export type HighlightMode = 'char' | 'line';
export type TextAlign = 'left' | 'center';

export interface HostLyricsSettings {
  readonly displayMode: DisplayMode;
  readonly background: BackgroundMode;
  readonly highlightMode: HighlightMode;
  readonly align: TextAlign;
  /** 宿主给的是 '20px' / '24px' / '32px'，这里转成数字 */
  readonly fontSizePx: number;
}

const FALLBACK: HostLyricsSettings = {
  displayMode: 'scroll',
  background: 'cover',
  highlightMode: 'char',
  align: 'center',
  fontSizePx: 32
};

const ALLOWED_FONT_SIZES = [20, 24, 32] as const;

function pick<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
}

function parseFontSize(value: unknown): number {
  if (typeof value !== 'string') return FALLBACK.fontSizePx;
  const parsed = Number(value.replace('px', ''));
  return (ALLOWED_FONT_SIZES as readonly number[]).includes(parsed) ? parsed : FALLBACK.fontSizePx;
}

/** 读取宿主歌词设置（同源 localStorage；失败即默认值） */
export function readHostLyricsSettings(target: Window): HostLyricsSettings {
  try {
    const raw = target.localStorage.getItem(HOST_STORAGE_KEYS.fullscreenLyricsSettings);
    if (raw === null || raw === '') return FALLBACK;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return FALLBACK;
    const record = parsed as Record<string, unknown>;
    return {
      displayMode: pick(record['displayMode'], ['scroll', 'single'] as const, FALLBACK.displayMode),
      background: pick(record['background'], ['on', 'cover', 'off'] as const, FALLBACK.background),
      highlightMode: pick(record['highlightMode'], ['char', 'line'] as const, FALLBACK.highlightMode),
      align: pick(record['align'], ['left', 'center'] as const, FALLBACK.align),
      fontSizePx: parseFontSize(record['fontSize'])
    };
  } catch (error) {
    warn('settings.read', error);
    return FALLBACK;
  }
}
