/** CSS 兜底后端：WebGL 不可用（或被降级）时的纯 DOM 渲染。
 *
 * 与 GL 版共享同一份 FrameState，只做"当前行 + 翻译 + 宽度百分比擦除"。
 * 效果远不如 GL 版，但保证插件在任何机器上都不断功能。
 */
import { warn } from '../shared/diagnostics';
import type { LyricsDoc } from '../shared/types';
import type { FrameState, RenderBackend, Viewport } from './types';

const CSS = `
:host { all: initial; }
.root {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 14px;
  padding: 0 8%;
  background: radial-gradient(120% 90% at 50% 42%, #131720 0%, #06070a 62%, #040508 100%);
  font-family: "Microsoft YaHei", "PingFang SC", "Source Han Sans SC", system-ui, sans-serif;
  color: #eef1f7;
  text-align: center;
  overflow: hidden;
}
.line { position: relative; display: inline-block; max-width: 100%; }
.base, .lit {
  font-weight: 600;
  font-size: 44px;
  line-height: 1.28;
  letter-spacing: 0.01em;
  white-space: pre-wrap;
  word-break: break-word;
}
.base { color: rgba(150, 160, 180, 0.55); }
.lit {
  position: absolute;
  left: 0;
  top: 0;
  overflow: hidden;
  width: 0;
  color: #f8faff;
  text-shadow: 0 0 18px rgba(255, 170, 120, 0.35);
}
.translation {
  font-size: 20px;
  color: rgba(180, 190, 210, 0.72);
}
.idle { font-size: 14px; letter-spacing: 0.24em; color: #3d4657; text-transform: uppercase; }
`;

export class CssBackend implements RenderBackend {
  readonly kind = 'css' as const;

  private doc: LyricsDoc | null = null;
  private root: HTMLElement | null = null;
  private lineBox: HTMLElement | null = null;
  private baseEl: HTMLElement | null = null;
  private litEl: HTMLElement | null = null;
  private translationEl: HTMLElement | null = null;
  private idleEl: HTMLElement | null = null;
  private shownLine = -2;
  private shownProgress = -1;
  private disposed = false;

  mount(host: HTMLElement): void {
    if (this.disposed || this.root !== null) return;
    const style = document.createElement('style');
    style.textContent = CSS;

    const root = document.createElement('div');
    root.className = 'root';

    const lineBox = document.createElement('div');
    lineBox.className = 'line';
    const baseEl = document.createElement('span');
    baseEl.className = 'base';
    const litEl = document.createElement('span');
    litEl.className = 'lit';
    lineBox.append(baseEl, litEl);

    const translationEl = document.createElement('div');
    translationEl.className = 'translation';

    const idleEl = document.createElement('div');
    idleEl.className = 'idle';
    idleEl.textContent = 'moelyrics cinema · css fallback';

    root.append(lineBox, translationEl, idleEl);
    host.append(style, root);

    this.root = root;
    this.lineBox = lineBox;
    this.baseEl = baseEl;
    this.litEl = litEl;
    this.translationEl = translationEl;
    this.idleEl = idleEl;
  }

  setLyrics(doc: LyricsDoc | null): void {
    this.doc = doc;
    this.shownLine = -2;
    this.shownProgress = -1;
  }

  setSong(): void {
    // CSS 兜底不渲染封面（保持代码最小）
  }

  resize(viewport: Viewport): void {
    const size = Math.round(Math.min(56, Math.max(24, viewport.height * 0.055)));
    const line = this.lineBox;
    if (line === null) return;
    for (const element of Array.from(line.querySelectorAll<HTMLElement>('.base, .lit'))) {
      element.style.fontSize = `${String(size)}px`;
    }
  }

  render(frame: FrameState): void {
    if (this.disposed) return;
    const doc = this.doc;
    const base = this.baseEl;
    const lit = this.litEl;
    const translation = this.translationEl;
    const idle = this.idleEl;
    if (base === null || lit === null || translation === null || idle === null) return;

    if (doc === null) {
      base.textContent = '';
      lit.textContent = '';
      translation.textContent = '';
      idle.style.display = '';
      return;
    }

    const index = frame.lineIndex;
    const line = index < 0 ? null : (doc.lines[index] ?? null);
    if (line === null) {
      base.textContent = '';
      lit.textContent = '';
      translation.textContent = '';
      idle.style.display = '';
      this.shownLine = -2;
      return;
    }
    idle.style.display = 'none';

    if (index !== this.shownLine) {
      this.shownLine = index;
      base.textContent = line.text;
      lit.textContent = line.text;
      translation.textContent = line.translated ?? '';
    }

    const progress = Math.min(1, Math.max(0, frame.progress01));
    if (Math.abs(progress - this.shownProgress) > 0.002) {
      this.shownProgress = progress;
      try {
        lit.style.width = `${(progress * 100).toFixed(2)}%`;
      } catch (error) {
        warn('css.progress', error);
      }
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.root?.remove();
    this.root = null;
    this.lineBox = null;
    this.baseEl = null;
    this.litEl = null;
    this.translationEl = null;
    this.idleEl = null;
    this.doc = null;
  }
}
