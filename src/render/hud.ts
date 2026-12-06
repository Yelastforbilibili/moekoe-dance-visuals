/** 调试 HUD：M1 用来肉眼验收"时钟/行/字/掉帧"是否正常，M6 起会做成可开关的开发者面板。
 *
 * 只在 shadowRoot 内渲染，文案用 textContent 赋值（歌词文本可能包含任意字符）。
 */
import { TIMING } from '../shared/constants';
import type { HudSnapshot } from '../shared/types';

export interface Hud {
  update(snapshot: HudSnapshot): void;
  destroy(): void;
}

const HUD_CSS = `
.hud {
  position: absolute;
  top: 14px;
  left: 14px;
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 10px 12px;
  border: 1px solid rgba(120, 140, 180, 0.24);
  border-radius: 10px;
  background: rgba(8, 10, 16, 0.72);
  color: #b8c4dc;
  font-family: ui-monospace, "Cascadia Mono", Consolas, monospace;
  font-size: 11px;
  line-height: 1.5;
  letter-spacing: 0.02em;
  white-space: pre;
  pointer-events: none;
}
.hud[data-state="active"] { border-color: rgba(96, 208, 176, 0.42); }
.hud[data-state="failed"] { border-color: rgba(232, 96, 112, 0.55); }
.hud .hero { color: #e8eefc; font-weight: 600; letter-spacing: 0.08em; }
.hud .dim { color: #6d7a92; }
.hud .lyric { color: #dfe7f7; max-width: 46vw; overflow: hidden; text-overflow: ellipsis; }
.hud .warn { color: #e8b46a; }
.hud .err { color: #e8607a; }
`;

const ROWS = {
  hero: 0,
  clock: 1,
  line: 2,
  lyric: 3,
  status: 4
} as const;

function formatClock(positionMs: number, durationMs: number): string {
  const toText = (ms: number): string => {
    const total = Math.max(0, ms) / 1000;
    const minutes = Math.floor(total / 60);
    const seconds = total - minutes * 60;
    return `${String(minutes)}:${seconds.toFixed(2).padStart(5, '0')}`;
  };
  return `${toText(positionMs)} / ${durationMs > 0 ? toText(durationMs) : '--:--.--'}`;
}

export function createHud(shadow: ShadowRoot): Hud {
  const doc = shadow.ownerDocument;
  const style = doc.createElement('style');
  style.textContent = HUD_CSS;
  shadow.appendChild(style);

  const panel = doc.createElement('div');
  panel.className = 'hud';
  panel.dataset['state'] = 'idle';
  const rows: HTMLElement[] = [];
  for (let index = 0; index < 5; index += 1) {
    const row = doc.createElement('div');
    if (index === ROWS.hero) row.className = 'hero';
    if (index === ROWS.lyric) row.className = 'lyric';
    if (index === ROWS.status) row.className = 'dim';
    rows.push(row);
    panel.appendChild(row);
  }
  shadow.appendChild(panel);

  let lastPaintAt = 0;
  let destroyed = false;

  return {
    update(snapshot: HudSnapshot): void {
      if (destroyed) return;
      const now = performance.now();
      if (now - lastPaintAt < TIMING.hudRefreshMs) return;
      lastPaintAt = now;

      panel.dataset['state'] = snapshot.state;
      const hero = rows[ROWS.hero];
      const clock = rows[ROWS.clock];
      const line = rows[ROWS.line];
      const lyric = rows[ROWS.lyric];
      const status = rows[ROWS.status];
      if (hero === undefined || clock === undefined || line === undefined || lyric === undefined || status === undefined) return;

      hero.textContent = `MoeLyrics Cinema · ${snapshot.state} · fps ${snapshot.fps.toFixed(0)}`;
      clock.textContent = `${formatClock(snapshot.positionMs, snapshot.durationMs)} · ${snapshot.playing ? 'playing' : 'paused'}`;
      line.textContent =
        snapshot.lineIndex < 0
          ? `line --/${String(snapshot.lineCount)} · char --`
          : `line ${String(snapshot.lineIndex + 1)}/${String(snapshot.lineCount)} · char ${String(snapshot.charIndex + 1)}/${String(snapshot.charCount)} · ${(snapshot.progress01 * 100).toFixed(1)}%`;
      lyric.textContent = snapshot.lineText === '' ? '—' : snapshot.lineText;
      status.textContent = `audio ${snapshot.audio} · lyrics ${snapshot.lyrics} · errors ${String(snapshot.errorCount)} · beat ${snapshot.beat.punch.toFixed(2)}/${snapshot.beat.pulse.toFixed(2)} · src ${snapshot.beatSource}`;
      status.className = snapshot.audio === 'missing' || snapshot.lyrics === 'error' ? 'err' : 'dim';
    },
    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      try {
        panel.remove();
        style.remove();
      } catch {
        // shadow 已经不可用时无需处理
      }
    }
  };
}
