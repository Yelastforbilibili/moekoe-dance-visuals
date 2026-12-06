/** 隔离世界入口（默认 world 的那条 content script）。
 *
 * 生产职责两条：
 * 1. 守卫扩展上下文是否还活着：宿主不推送"插件被禁用/卸载/刷新"事件（见 docs/01-调研结论.md），
 *    所以只能在隔离世界轮询 `chrome.runtime.id`；一旦失效立刻通知主世界清理全部副作用。
 * 2. 提供 `chrome.runtime.getURL()` 算出的资源地址 —— 主世界没有 `chrome.runtime`，
 *    而移植层要 `fetch()` 骷髅点云、音乐速度 worker 脚本、Sonic Workshop 桥页面。
 */
import { postToMain, listenFromMain } from '../shared/bridge';
import type { ExtensionAssets } from '../shared/assets';
import { TIMING } from '../shared/constants';
import { emitDiagnostic, safe, warn } from '../shared/diagnostics';

/** 扩展上下文是否仍然有效（被禁用/卸载/重载后会抛错或 id 变空） */
function contextAlive(): boolean {
  try {
    const runtime = chrome.runtime;
    return typeof runtime?.id === 'string' && runtime.id !== '';
  } catch {
    return false;
  }
}

/** 三个运行时资源地址；`getURL` 缺任何一项都退回空串（主世界会当"没地址"处理） */
function resolveAssets(): ExtensionAssets {
  const url = (path: string): string => {
    try {
      const built = chrome.runtime.getURL(path);
      return typeof built === 'string' ? built : '';
    } catch (error) {
      warn(`isolated.getURL:${path}`, error);
      return '';
    }
  };
  return {
    skullBinUrl: url('assets/skull-decimation-points.dat'),
    tempoScriptUrl: url('vendor/music-tempo.min.js'),
    workshopBridgeUrl: url('vendor/sonic-workshop/mineradio-bridge.html')
  };
}

function boot(): void {
  emitDiagnostic('boot', 'isolated');
  safe('isolated.hello', () => postToMain(window, 'hello', { href: location.href }));

  // 地址要早于主世界首次 mount 送到（主世界也会主动发 need-assets 再来要一次）
  safe('isolated.assets', () => {
    const assets = resolveAssets();
    postToMain(window, 'assets', assets);
    emitDiagnostic('boot', 'isolated.assets', `skull=${String(assets.skullBinUrl !== '')} tempo=${String(assets.tempoScriptUrl !== '')} workshop=${String(assets.workshopBridgeUrl !== '')}`);
  });

  const offAssets = safe('isolated.listenAssets', () =>
    listenFromMain(window, (envelope) => {
      if (envelope.kind !== 'need-assets') return;
      safe('isolated.assets.reply', () => postToMain(window, 'assets', resolveAssets()));
    })
  );
  void offAssets;

  const timer = window.setInterval(() => {
    if (contextAlive()) return;
    window.clearInterval(timer);
    warn('isolated.contextLost', new Error('chrome.runtime.id 失效'));
    safe('isolated.shutdown', () => postToMain(window, 'shutdown', { reason: 'extension-context-invalidated' }));
  }, TIMING.selfCheckMs);
}

safe('isolated.boot', boot);
