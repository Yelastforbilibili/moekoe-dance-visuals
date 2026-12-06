/**
 * 宿主「原版控制台」增强：透明度 / DIY 拖动与等比缩放 / 重置。
 *
 * 对象是宿主全屏歌词页左侧那块（封面 + 歌名 + 进度条 + 操作按钮），选择器 `.lyrics-screen .left-section`。
 * 宿主原本挂在右上角设置面板（`.fullscreen-lyrics-settings`）里的 5 项设置，在我们的接管下全部失效，
 * 因此这里把它们替换成 4 项：透明度、DIY（开始/结束）、重置位置、重置大小。
 *
 * 关键约束（与用户对齐过的）：
 *   - 缩放一律走 `transform: scale()`，等比、文字不重排；
 *   - 位置/缩放的锚点按「对角不动」处理（拖左上角时右下角钉住）；
 *   - 允许拖到屏幕外（因为有重置）；
 *   - 位置与缩放持久化到 localStorage；重置只清对应项；
 *   - 透明度不影响点击（只改 opacity）。
 */

const STORE_KEY = 'moelyrics-console-v1';
const MIN_SCALE = 0.35;
const MAX_SCALE = 2.6;

export interface ConsoleState {
  opacity: number; // 0..1
  x: number; // px 平移
  y: number;
  k: number; // 等比缩放
  enabled: boolean; // 插件总开关：关闭后不再接管歌词页
}

export interface HostConsoleOptions {
  doc: Document;
  root: HTMLElement;
  log: (level: 'info' | 'warn', label: string, detail?: string) => void;
  /** 总开关变化时回调（enabled=false 表示退出接管） */
  onEnabledChange?: (enabled: boolean) => void;
}

export interface HostConsoleHandle {
  readonly mounted: boolean;
  state(): ConsoleState & { diy: boolean };
  mount(): void;
  /** 宿主重新渲染歌词页后调用：重新应用透明度/位移/缩放并刷新判定框 */
  refresh(): void;
  dispose(): void;
}

const DEFAULT_STATE: ConsoleState = { opacity: 1, x: 0, y: 0, k: 1, enabled: true };

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function readState(): ConsoleState {
  try {
    const raw = window.localStorage.getItem(STORE_KEY);
    if (raw === null) return { ...DEFAULT_STATE };
    const parsed = JSON.parse(raw) as Partial<ConsoleState>;
    return {
      opacity: clamp(typeof parsed.opacity === 'number' && Number.isFinite(parsed.opacity) ? parsed.opacity : 1, 0, 1),
      x: typeof parsed.x === 'number' && Number.isFinite(parsed.x) ? parsed.x : 0,
      y: typeof parsed.y === 'number' && Number.isFinite(parsed.y) ? parsed.y : 0,
      k: clamp(typeof parsed.k === 'number' && Number.isFinite(parsed.k) ? parsed.k : 1, MIN_SCALE, MAX_SCALE),
      enabled: parsed.enabled !== false,
    };
  } catch {
    return { ...DEFAULT_STATE };
  }
}

function writeState(state: ConsoleState): void {
  try {
    window.localStorage.setItem(STORE_KEY, JSON.stringify(state));
  } catch {
    /* 存储不可用时静默：设置只在本会话生效 */
  }
}

/**
 * 面板 + DIY 判定框。全部挂在我们自己的 overlay 根节点下，
 * 不碰宿主的 Vue 树（宿主设置面板用 CSS 隐藏）。
 */
export function createHostConsole(options: HostConsoleOptions): HostConsoleHandle {
  const { doc, root, log } = options;
  let state = readState();
  let mounted = false;
  let diy = false;
  let consoleEl: HTMLElement | null = null;
  let panel: HTMLElement | null = null;
  let frame: HTMLElement | null = null;
  let opacityInput: HTMLInputElement | null = null;
  let opacityOut: HTMLElement | null = null;
  let startBtn: HTMLButtonElement | null = null;
  let stopBtn: HTMLButtonElement | null = null;
  let enabledBtn: HTMLButtonElement | null = null;
  let dragCleanup: (() => void) | null = null;

  /** 找到宿主的左侧控制台（宿主是 Vue 组件，节点可能重挂，所以每次用到都重查） */
  const findConsole = (): HTMLElement | null => {
    const el = doc.querySelector<HTMLElement>('.lyrics-screen .left-section');
    return el ?? null;
  };

  const applyOpacity = (): void => {
    const el = findConsole();
    if (el === null) return;
    el.style.opacity = state.opacity >= 0.999 ? '' : String(state.opacity);
  };

  const applyTransform = (): void => {
    const el = findConsole();
    if (el === null) return;
    const identity = state.x === 0 && state.y === 0 && Math.abs(state.k - 1) < 0.0005;
    if (identity) {
      el.style.transform = '';
      el.style.transformOrigin = '';
    } else {
      el.style.transformOrigin = '0 0';
      el.style.transform = `translate(${state.x}px, ${state.y}px) scale(${state.k})`;
    }
  };

  const syncPanelUi = (): void => {
    if (opacityInput !== null) opacityInput.value = String(Math.round(state.opacity * 100));
    if (opacityOut !== null) opacityOut.textContent = `${Math.round(state.opacity * 100)}%`;
    if (startBtn !== null) startBtn.classList.toggle('active', diy);
    if (stopBtn !== null) stopBtn.classList.toggle('active', !diy);
    if (frame !== null) frame.hidden = !diy || !state.enabled;
    if (enabledBtn !== null) {
      enabledBtn.textContent = state.enabled ? '已开启' : '已关闭';
      enabledBtn.classList.toggle('active', state.enabled);
      enabledBtn.setAttribute('aria-pressed', state.enabled ? 'true' : 'false');
    }
    const onlyOn = panel?.querySelector<HTMLElement>('.mcp-only-on');
    if (onlyOn != null) onlyOn.hidden = !state.enabled;
    const offHint = panel?.querySelector<HTMLElement>('.mcp-off-hint');
    if (offHint != null) offHint.hidden = state.enabled;
  };

  /**
   * 总开关：关闭后把歌词页交回宿主原版。
   *  - body 上加 `moelyrics-off`，CSS 里隐藏我们的舞台层并放开宿主歌词与设置面板；
   *  - 控制台的透明度/位移/缩放全部还原；
   *  - 判定框收起；
   *  - 面板本身保留（否则关掉就再也打不开了）。
   */
  const applyEnabled = (): void => {
    const body = doc.body;
    if (body !== null) body.classList.toggle('moelyrics-off', !state.enabled);
    if (!state.enabled) {
      setDiy(false);
      const el = findConsole();
      if (el !== null) {
        el.style.opacity = '';
        el.style.transform = '';
        el.style.transformOrigin = '';
      }
    } else {
      applyOpacity();
      applyTransform();
      placeFrame();
    }
    syncPanelUi();
  };

  const setEnabled = (on: boolean): void => {
    if (state.enabled === on) return;
    state.enabled = on;
    if (!on) setDiy(false);
    persist();
    applyEnabled();
    log('info', 'console.enabled', String(on));
    options.onEnabledChange?.(on);
  };

  /** DIY 判定框：跟随控制台矩形（fixed 坐标，越界也照实显示） */
  const placeFrame = (): void => {
    if (frame === null) return;
    const el = findConsole();
    if (el === null) {
      frame.hidden = true;
      return;
    }
    // 判定框挂在宿主 `.lyrics-screen` 下（控制台的兄弟节点），这样它能独立于 overlay
    // 的层级直接盖在控制台（z-index:3）之上；整块框都是拖动热区，不只是虚线边。
    // 歌词页是 v-if 浮层，重挂后旧的 `.lyrics-screen` 会连同判定框一起被移除，这里补一次挂回。
    const hostParent = el.parentElement;
    if (hostParent !== null && frame.parentElement !== hostParent) {
      try {
        hostParent.appendChild(frame);
      } catch {
        /* 忽略：宿主正在重建 DOM 时可能抛错，下一帧 placeFrame 会再试 */
      }
    }
    const rect = el.getBoundingClientRect();
    frame.style.left = `${rect.left}px`;
    frame.style.top = `${rect.top}px`;
    frame.style.width = `${rect.width}px`;
    frame.style.height = `${rect.height}px`;
    frame.style.setProperty('--console-scale', String(state.k));
  };

  const persist = (): void => {
    writeState(state);
  };

  const setDiy = (on: boolean): void => {
    if (diy === on) return;
    diy = on;
    if (on) {
      const el = findConsole();
      if (el === null) {
        log('warn', 'console.diy', '找不到 .lyrics-screen .left-section');
        diy = false;
        syncPanelUi();
        return;
      }
      // DIY 期间屏蔽控制台自身的点击，避免误触播放/进度
      el.dataset.moelyricsDiy = '1';
      bindDrag();
      log('info', 'console.diy', 'start');
    } else {
      const el = findConsole();
      if (el !== null) delete el.dataset.moelyricsDiy;
      dragCleanup?.();
      dragCleanup = null;
      log('info', 'console.diy', 'stop');
    }
    syncPanelUi();
    placeFrame();
  };

  /** 拖动移动 + 四角等比缩放 */
  const bindDrag = (): void => {
    if (frame === null) return;
    dragCleanup?.();
    let mode: 'move' | 'nw' | 'ne' | 'sw' | 'se' | null = null;
    let startPointer = { x: 0, y: 0 };
    let startState = { x: 0, y: 0, k: 1 };
    let baseRect = { left: 0, top: 0, width: 0, height: 0 };

    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target as HTMLElement | null;
      const el = findConsole();
      if (el === null) return;
      const handle = target?.dataset?.corner as 'nw' | 'ne' | 'sw' | 'se' | undefined;
      mode = handle ?? 'move';
      event.preventDefault();
      event.stopPropagation();
      startPointer = { x: event.clientX, y: event.clientY };
      startState = { x: state.x, y: state.y, k: state.k };
      const rect = el.getBoundingClientRect();
      baseRect = { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
      doc.addEventListener('pointermove', onPointerMove, true);
      doc.addEventListener('pointerup', onPointerUp, true);
    };

    const onPointerMove = (event: PointerEvent): void => {
      if (mode === null) return;
      const dx = event.clientX - startPointer.x;
      const dy = event.clientY - startPointer.y;
      if (mode === 'move') {
        state.x = startState.x + dx;
        state.y = startState.y + dy;
      } else {
        // 等比缩放：对角锚点固定。transform-origin 是 0 0，渲染尺寸 = 布局尺寸 × k，
        // 所以「锚点不动」等价于 x/y 按 (k0 - k) 补偿：x = x0 + W0*(k0-k)（左侧角）或保持 x0（右侧角）。
        const w0 = baseRect.width / startState.k; // 未缩放的布局宽高
        const h0 = baseRect.height / startState.k;
        if (w0 <= 0 || h0 <= 0) return;
        const right = baseRect.left + baseRect.width;
        const bottom = baseRect.top + baseRect.height;
        const east = mode === 'se' || mode === 'ne';
        const south = mode === 'se' || mode === 'sw';
        // 指针绝对坐标 = 被拖角所在边的坐标 + 位移
        const pointerX = (east ? right : baseRect.left) + dx;
        const pointerY = (south ? bottom : baseRect.top) + dy;
        const kx = (east ? pointerX - baseRect.left : right - pointerX) / w0;
        const ky = (south ? pointerY - baseRect.top : bottom - pointerY) / h0;
        const k = clamp(Math.max(kx, ky), MIN_SCALE, MAX_SCALE);
        state.k = k;
        const shiftW = w0 * (startState.k - k);
        const shiftH = h0 * (startState.k - k);
        state.x = mode === 'nw' || mode === 'sw' ? startState.x + shiftW : startState.x;
        state.y = mode === 'nw' || mode === 'ne' ? startState.y + shiftH : startState.y;
      }
      applyTransform();
      placeFrame();
    };

    const onPointerUp = (): void => {
      if (mode === null) return;
      mode = null;
      doc.removeEventListener('pointermove', onPointerMove, true);
      doc.removeEventListener('pointerup', onPointerUp, true);
      persist();
    };

    frame.addEventListener('pointerdown', onPointerDown, true);
    dragCleanup = () => {
      frame?.removeEventListener('pointerdown', onPointerDown, true);
      doc.removeEventListener('pointermove', onPointerMove, true);
      doc.removeEventListener('pointerup', onPointerUp, true);
    };
  };

  const buildPanel = (): HTMLElement => {
    const box = doc.createElement('div');
    box.id = 'moelyrics-console-panel';
    box.innerHTML =
      '<div class="mcp-handle" aria-hidden="true"></div>' +
      '<div class="mcp-body">' +
      '<div class="mcp-title">控制台</div>' +
      '<div class="mcp-sub">宿主歌词页左侧 · 透明度与 DIY</div>' +
      '<div class="mcp-master">' +
      '<span class="mcp-label">插件总开关</span>' +
      '<button id="mcp-enabled" class="mcp-btn mcp-mini" type="button" aria-pressed="true">已开启</button>' +
      '</div>' +
      '<div class="mcp-only-on">' +
      '<label class="mcp-row mcp-row-slider">' +
      '<span class="mcp-label">透明度</span>' +
      '<input id="mcp-opacity" class="mcp-range" type="range" min="0" max="100" step="1" value="100">' +
      '<output id="mcp-opacity-out" class="mcp-out">100%</output>' +
      '</label>' +
      '<div class="mcp-group">' +
      '<div class="mcp-group-title">原版控制台 DIY</div>' +
      '<div class="mcp-seg">' +
      '<button id="mcp-diy-start" class="mcp-btn" type="button">开始 DIY</button>' +
      '<button id="mcp-diy-stop" class="mcp-btn" type="button">结束 DIY</button>' +
      '</div>' +
      '</div>' +
      '<div class="mcp-group">' +
      '<div class="mcp-actions">' +
      '<button id="mcp-reset-pos" class="mcp-btn" type="button">重置控制台位置</button>' +
      '<button id="mcp-reset-size" class="mcp-btn" type="button">重置控制台大小</button>' +
      '</div>' +
      '</div>' +
      '<div class="mcp-hint">开始 DIY 后：拖动判定框移动 · 四角等比缩放 · 可拖到屏幕外</div>' +
      '</div>' +
      '<div class="mcp-hint mcp-off-hint" hidden>插件已关闭：歌词页交回宿主原版。点上面的开关可重新接管。</div>' +
      '</div>';
    return box;
  };

  const buildFrame = (): HTMLElement => {
    const box = doc.createElement('div');
    box.id = 'moelyrics-diy-frame';
    box.hidden = true;
    box.innerHTML =
      '<div class="mdif-label">拖动移动 · 四角缩放</div>' +
      '<div class="mdif-handle" data-corner="nw"></div>' +
      '<div class="mdif-handle" data-corner="ne"></div>' +
      '<div class="mdif-handle" data-corner="sw"></div>' +
      '<div class="mdif-handle" data-corner="se"></div>';
    return box;
  };

  const mount = (): void => {
    if (mounted) return;
    mounted = true;

    panel = buildPanel();
    root.appendChild(panel);
    frame = buildFrame();
    root.appendChild(frame);

    opacityInput = panel.querySelector<HTMLInputElement>('#mcp-opacity');
    opacityOut = panel.querySelector<HTMLElement>('#mcp-opacity-out');
    startBtn = panel.querySelector<HTMLButtonElement>('#mcp-diy-start');
    stopBtn = panel.querySelector<HTMLButtonElement>('#mcp-diy-stop');

    opacityInput?.addEventListener('input', () => {
      state.opacity = clamp(Number(opacityInput?.value ?? 100) / 100, 0, 1);
      applyOpacity();
      syncPanelUi();
      persist();
    });
    startBtn?.addEventListener('click', () => setDiy(true));
    stopBtn?.addEventListener('click', () => setDiy(false));
    panel.querySelector('#mcp-reset-pos')?.addEventListener('click', () => {
      state.x = 0;
      state.y = 0;
      applyTransform();
      placeFrame();
      persist();
      log('info', 'console.reset', 'position');
    });
    panel.querySelector('#mcp-reset-size')?.addEventListener('click', () => {
      state.k = 1;
      applyTransform();
      placeFrame();
      persist();
      log('info', 'console.reset', 'size');
    });
    enabledBtn = panel.querySelector<HTMLButtonElement>('#mcp-enabled');
    enabledBtn?.addEventListener('click', () => {
      setEnabled(!state.enabled);
    });

    consoleEl = findConsole();
    if (consoleEl === null) log('warn', 'console.mount', '未找到 .lyrics-screen .left-section');
    applyEnabled();

    // 窗口尺寸变化时重算判定框
    window.addEventListener('resize', placeFrame);
    doc.addEventListener('pointermove', placeFrame, true);
    log('info', 'console.mount', JSON.stringify(state));
  };

  const dispose = (): void => {
    if (!mounted) return;
    mounted = false;
    setDiy(false);
    dragCleanup?.();
    dragCleanup = null;
    doc.removeEventListener('pointermove', placeFrame, true);
    window.removeEventListener('resize', placeFrame);
    panel?.remove();
    frame?.remove();
    panel = null;
    frame = null;
    const el = findConsole();
    if (el !== null) {
      el.style.opacity = '';
      el.style.transform = '';
      el.style.transformOrigin = '';
      delete el.dataset.moelyricsDiy;
    }
  };

  return {
    get mounted() {
      return mounted;
    },
    state() {
      return { ...state, diy };
    },
    mount,
    refresh() {
      if (!mounted) return;
      applyEnabled();
    },
    dispose,
  };
}
