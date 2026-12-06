/** 移植层的外壳 DOM。
 *
 * 为什么不放 Shadow DOM：Mineradio 的模块大量使用 `document.getElementById('canvas-container')`
 * 这类全局查询，Shadow 根会直接把它们打空。所以走 light DOM，靠 CSS 前缀收窄（见 build-assets.mjs）。
 */
import {
  CANVAS_CONTAINER_HTML,
  FX_FAB_HTML,
  FX_PANEL_CSS,
  FX_PANEL_HTML,
  OVERLAY_CSS,
  SONIC_MONITOR_HTML
} from './generated/assets';

const ROOT_ID = 'moelyrics-overlay';
const STYLE_ID = 'moelyrics-port-style';
const BODY_CLASS = 'moelyrics-port';

export interface PortOverlay {
  readonly root: HTMLElement;
  readonly canvasContainer: HTMLElement;
  readonly stageLyrics: HTMLElement;
  readonly panel: HTMLElement | null;
  readonly fab: HTMLElement | null;
  /** 把根节点挂进宿主歌词页的容器（.lyrics-screen） */
  attach(host: HTMLElement): void;
  /** 从宿主容器里摘下，但**不销毁**（移植层是常驻的，反复重建代价太大） */
  detach(): void;
  readonly attached: boolean;
  destroy(): void;
}

function insertStyleOnce(doc: Document): void {
  if (doc.getElementById(STYLE_ID) !== null) return;
  const style = doc.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `${FX_PANEL_CSS}\n${OVERLAY_CSS}`;
  (doc.head ?? doc.documentElement).appendChild(style);
}

function makeSkeleton(doc: Document): HTMLElement {
  const root = doc.createElement('div');
  root.id = ROOT_ID;
  root.setAttribute('data-state', 'detached');

  // 原版 index.html:74-75 的两个封面模糊底（`03-beat/05-cover-loading-crop.js:81-115 setAlbumBackground()`
  // 会按 id 取它们来画当前封面）。必须放在 canvas 之前，靠 CSS 决定层级。
  const albumBg = doc.createElement('div');
  albumBg.id = 'album-bg';
  const albumBgNext = doc.createElement('div');
  albumBgNext.id = 'album-bg-next';
  albumBgNext.setAttribute('aria-hidden', 'true');
  root.appendChild(albumBg);
  root.appendChild(albumBgNext);

  // Sonic Workshop（preset 8 = 音域回响·Wallpaper Engine）的宿主层。
  // 原版由 `presets/sonic-workshop-preset.js:526 ensureLayer()` 自己在 `#canvas-container` 前插一个
  // `#sonic-workshop-layer`，但那个函数走 `document.getElementById(...)` —— 我们用 document 外观
  // （prologue.js 的 `__mrCreateDocumentFacade`）会给"宿主没有的元素"返回游离替身，
  // 于是 ensureLayer 以为层已经存在、永远不建真 iframe。这里先把真节点铺好。
  const workshopLayer = doc.createElement('div');
  workshopLayer.id = 'sonic-workshop-layer';
  workshopLayer.setAttribute('aria-hidden', 'true');
  root.appendChild(workshopLayer);

  const canvas = doc.createElement('div');
  canvas.innerHTML = CANVAS_CONTAINER_HTML.trim();
  const canvasContainer = canvas.firstElementChild as HTMLElement | null;

  const stageLyrics = doc.createElement('div');
  stageLyrics.id = 'stage-lyrics';

  const fab = doc.createElement('div');
  fab.innerHTML = FX_FAB_HTML.trim();

  const panel = doc.createElement('div');
  panel.innerHTML = FX_PANEL_HTML.trim();

  const sonic = doc.createElement('div');
  sonic.innerHTML = SONIC_MONITOR_HTML.trim();
  const sonicCanvas = sonic.firstElementChild;

  if (canvasContainer !== null) root.appendChild(canvasContainer);
  root.appendChild(stageLyrics);
  // 监视器画布在原版位于面板内部；若片段已经在面板 HTML 里，就不要重复插入（重复 id 会让移植层取到错的那个）
  if (sonicCanvas !== null && panel.querySelector('#sonic-audio-monitor-canvas') === null) {
    root.appendChild(sonicCanvas);
  }
  for (const node of [...fab.children]) root.appendChild(node);
  for (const node of [...panel.children]) root.appendChild(node);

  // 原版 public/index.html:1466-1468 的隐藏文件输入，`07-fx/03-cover-picker-fonts.js:157
  // triggerLyricFontUpload()` 会 `document.getElementById('lyric-font-input').click()`。
  // 它不在我们切出来的 #fx-panel 片段里（那段只到 1102 行），所以这里按原文补一个；
  // change 监听由 `MR.state.enableFontUpload()` 绑定（原版在未移植的 `07-fx/05-upload-dragdrop.js:328-329`）。
  const fontInput = doc.createElement('input');
  fontInput.type = 'file';
  fontInput.id = 'lyric-font-input';
  fontInput.setAttribute(
    'accept',
    '.ttf,.otf,.woff,.woff2,font/ttf,font/otf,font/woff,font/woff2,application/font-woff,application/x-font-ttf,application/x-font-otf',
  );
  fontInput.style.display = 'none';
  root.appendChild(fontInput);

  // 原版 public/index.html 的 `#toast`（`00-state/09-idle-toast-libraries.js:484 showToast()` 往里写字，
  // 全移植集合里有 243 处调用）。它不在我们切出来的 #fx-panel 片段里，
  // 缺了它 showToast 会写到 document 外观返回的游离替身上 —— 表现为「所有提示静默失败」。
  const toast = doc.createElement('div');
  toast.id = 'toast';
  root.appendChild(toast);

  return root;
}

export function createPortOverlay(doc: Document): PortOverlay {
  insertStyleOnce(doc);
  const root = makeSkeleton(doc);
  // 先挂到 documentElement：宿主歌词页还没出现时它也得存在（移植层在首次挂载时启动，之后常驻）
  (doc.body ?? doc.documentElement).appendChild(root);

  const canvasContainer = root.querySelector<HTMLElement>('#canvas-container');
  const stageLyrics = root.querySelector<HTMLElement>('#stage-lyrics');
  if (canvasContainer === null || stageLyrics === null) {
    throw new Error('overlay 骨架缺少 #canvas-container 或 #stage-lyrics');
  }

  let hostParent: HTMLElement | null = null;

  return {
    root,
    canvasContainer,
    stageLyrics,
    panel: root.querySelector<HTMLElement>('#fx-panel'),
    fab: root.querySelector<HTMLElement>('#fx-fab'),
    get attached(): boolean {
      return hostParent !== null;
    },
    attach(host: HTMLElement): void {
      if (hostParent === host) return;
      host.appendChild(root);
      hostParent = host;
      root.setAttribute('data-state', 'attached');
      doc.body?.classList.add(BODY_CLASS);
    },
    detach(): void {
      if (hostParent === null) return;
      root.setAttribute('data-state', 'detached');
      (doc.body ?? doc.documentElement).appendChild(root);
      hostParent = null;
      doc.body?.classList.remove(BODY_CLASS);
    },
    destroy(): void {
      doc.body?.classList.remove(BODY_CLASS);
      root.remove();
      doc.getElementById(STYLE_ID)?.remove();
    }
  };
}
