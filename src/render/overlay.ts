/** 覆盖层：挂在 `document.body` 末尾的全屏根节点（open shadowRoot 隔离样式）。
 *
 * 铁律：不改宿主 DOM 结构、不给宿主元素加类、样式全部关在 shadowRoot 里
 * （宿主的 `* { user-select: none }` 等全局规则不会影响内部，我们也不外泄）。
 */
import { OVERLAY_ID, OVERLAY_Z_INDEX } from '../shared/constants';
import { warn } from '../shared/diagnostics';

export interface Overlay {
  readonly root: HTMLElement;
  readonly shadow: ShadowRoot;
  /** 视觉舞台：M2 起挂 WebGL canvas */
  readonly stage: HTMLElement;
  /** 摘掉 M1 的占位文案（真实后端挂载后调用） */
  clearPlaceholder(): void;
  destroy(): void;
}

const OVERLAY_CSS = `
:host {
  all: initial;
  color-scheme: dark;
}
.stage {
  position: absolute;
  inset: 0;
  overflow: hidden;
  background: #06070a;
  font-family: "Microsoft YaHei", "PingFang SC", system-ui, sans-serif;
}
.stage.is-placeholder {
  display: grid;
  place-items: center;
}
.placeholder {
  margin: 0;
  color: #3d4657;
  font-size: 13px;
  letter-spacing: 0.24em;
  text-transform: uppercase;
  user-select: none;
}
`;

export function createOverlay(doc: Document): Overlay {
  const root = doc.createElement('div');
  root.id = OVERLAY_ID;
  root.setAttribute('data-moelyrics', 'root');
  root.style.cssText = [
    'position:fixed',
    'inset:0',
    `z-index:${OVERLAY_Z_INDEX}`,
    'pointer-events:none',
    'overflow:hidden'
  ].join(';');

  const shadow = root.attachShadow({ mode: 'open' });
  const style = doc.createElement('style');
  style.textContent = OVERLAY_CSS;
  shadow.appendChild(style);

  const stage = doc.createElement('div');
  stage.className = 'stage is-placeholder';
  const placeholder = doc.createElement('p');
  placeholder.className = 'placeholder';
  placeholder.textContent = 'moelyrics cinema · m1 skeleton';
  stage.appendChild(placeholder);
  shadow.appendChild(stage);

  const parent = doc.body ?? doc.documentElement;
  // 防御：上一次注入可能残留同 id 的根节点（扩展热重载/二次注入），先清掉
  try {
    doc.getElementById(OVERLAY_ID)?.remove();
  } catch (error) {
    warn('overlay.cleanup', error);
  }
  parent.appendChild(root);

  let destroyed = false;
  return {
    root,
    shadow,
    stage,
    clearPlaceholder(): void {
      stage.classList.remove('is-placeholder');
      placeholder.remove();
    },
    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      try {
        root.remove();
      } catch (error) {
        warn('overlay.destroy', error);
      }
    }
  };
}
