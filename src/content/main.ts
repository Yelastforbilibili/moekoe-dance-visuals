/** 主世界入口（content_scripts 里声明 `"world": "MAIN"` 的那一条）。
 *
 * 只有主世界能访问 `window.kugouapi` / `window.electronAPI`，音频真值也只能在这里拿到，
 * 所以插件的全部运行逻辑都在主世界；隔离世界只做"扩展还有没有活着"的看门狗。
 *
 * 时序：本脚本在 `document_start` 注入，必须**立刻**装音频探针——宿主的
 * `AudioController.js` 会 `new Audio()`，晚一步就抓不到实例（实测启动后 67ms 就已创建）。
 * 需要 DOM 的部分（歌词页侦测、覆盖层）由 Session 内部等 DOM 就绪后再做。
 */
import { Session } from './session';
import { listenFromIsolated, postToIsolated } from '../shared/bridge';
import { emitDiagnostic, diagnosticHistory, errorText, safe, warn } from '../shared/diagnostics';
import { extensionAssetsReady, getExtensionAssets, setExtensionAssets } from '../shared/assets';
import type { DevHandle } from '../shared/types';

const VERSION = typeof __VERSION__ === 'string' ? __VERSION__ : '0.0.0-dev';

/** 页面级单例守卫：同一页面若被注入两次（扩展热重载、重复 match），后来者接管并先拆掉前者 */
const PAGE_GUARD_KEY = '__moelyricsPageGuard';

interface PageGuard {
  dispose(): void;
}

function takeOverPreviousInstance(target: Window): void {
  const record = target as unknown as Record<string, unknown>;
  const previous = record[PAGE_GUARD_KEY];
  if (previous === undefined || previous === null || typeof previous !== 'object') return;
  const dispose = (previous as { dispose?: unknown }).dispose;
  if (typeof dispose === 'function') {
    try {
      (dispose as () => void)();
    } catch (error) {
      warn('main.takeOver', error);
    }
  }
  delete record[PAGE_GUARD_KEY];
}

function boot(): void {
  takeOverPreviousInstance(window);
  emitDiagnostic('boot', `main@${VERSION}`);

  const session = safe('main.createSession', () => new Session({ doc: document, target: window, version: VERSION }));
  if (session === undefined) {
    warn('main.boot', new Error('Session 创建失败'));
    return;
  }

  session.start();

  let unsubscribeBridge: (() => void) | null = null;
  let closed = false;

  const shutdown = (): void => {
    if (closed) return;
    closed = true;
    session.dispose();
    try {
      unsubscribeBridge?.();
    } catch (error) {
      warn('main.unsubscribe', error);
    }
    unsubscribeBridge = null;
    const record = window as unknown as Record<string, unknown>;
    if (record[PAGE_GUARD_KEY] === guard) delete record[PAGE_GUARD_KEY];
    if (window.__moelyrics !== undefined) delete window.__moelyrics;
  };

  // 扩展被禁用/卸载/刷新时，隔离世界会先发现（`chrome.runtime.id` 失效）
  unsubscribeBridge = listenFromIsolated(window, (envelope) => {
    if (envelope.kind === 'assets') {
      // 主世界没有 chrome.runtime：骷髅点云 / 节拍 worker / Sonic Workshop 桥的地址只能由隔离世界给
      const assets = safe('main.assets', () => setExtensionAssets(envelope.payload as never)) ?? getExtensionAssets();
      emitDiagnostic('info', 'main.assets', assets.skullBinUrl === '' ? 'skull=missing' : 'skull=ok');
      safe('main.assets.apply', () => session.refreshAssets());
      return;
    }
    if (envelope.kind !== 'shutdown') return;
    emitDiagnostic('warn', 'main.shutdown', envelope.payload === undefined ? '' : errorText(envelope.payload));
    shutdown();
  });

  // 主动要一次（隔离世界可能比我们晚一步注入；它 boot 时也会主动推）
  if (!extensionAssetsReady()) safe('main.needAssets', () => postToIsolated(window, 'need-assets'));

  const guard: PageGuard = {
    dispose: () => {
      shutdown();
    }
  };
  (window as unknown as Record<string, unknown>)[PAGE_GUARD_KEY] = guard;

  if (__DEV__) {
    const handle: DevHandle = {
      version: VERSION,
      snapshot: () => session.snapshot(),
      mountCount: () => session.mountCount,
      diagnostics: () => diagnosticHistory(),
      probeLyrics: (hash: string) => session.probeLyrics(hash),
      timing: () => session.timing(),
      dispose: () => {
        shutdown();
      }
    };
    window.__moelyrics = handle;
  }
}

safe('main.boot', boot);
