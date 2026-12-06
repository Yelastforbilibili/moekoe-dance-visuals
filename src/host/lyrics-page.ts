/** 监听宿主歌词浮层（`.lyrics-bg`）的出现/消失。
 *
 * 判定策略（docs/03-M0实测结论.md）：
 * - MutationObserver 只用来"尽早"触发检查，不作为真相来源；
 * - 每 `detectFallbackMs` 兜底轮询一次，防漏；
 * - 消失必须持续 `hostLostConfirmMs` 才算真的关闭（宿主关歌词有 300ms 离场动画）。
 */
import { SELECTORS, TIMING } from '../shared/constants';
import { warn } from '../shared/diagnostics';

export interface LyricsPageWatcher {
  readonly present: boolean;
  stop(): void;
}

function isPresent(doc: Document): boolean {
  try {
    return doc.querySelector(SELECTORS.lyricsBg) !== null;
  } catch {
    return false;
  }
}

export function watchLyricsPage(doc: Document, onChange: (present: boolean) => void): LyricsPageWatcher {
  let reported = false;
  let stopped = false;
  let debounceTimer: number | null = null;
  let hideTimer: number | null = null;

  const clearTimer = (handle: number | null): null => {
    if (handle !== null) window.clearTimeout(handle);
    return null;
  };

  const report = (next: boolean): void => {
    if (stopped || next === reported) return;
    reported = next;
    try {
      onChange(next);
    } catch (error) {
      warn('lyricsPage.onChange', error);
    }
  };

  const evaluate = (): void => {
    if (stopped) return;
    if (isPresent(doc)) {
      hideTimer = clearTimer(hideTimer);
      report(true);
      return;
    }
    if (hideTimer !== null) return;
    hideTimer = window.setTimeout(() => {
      hideTimer = null;
      if (!isPresent(doc)) report(false);
    }, TIMING.hostLostConfirmMs);
  };

  const schedule = (): void => {
    if (stopped || debounceTimer !== null) return;
    debounceTimer = window.setTimeout(() => {
      debounceTimer = null;
      evaluate();
    }, TIMING.detectDebounceMs);
  };

  const observer = new MutationObserver(schedule);
  try {
    observer.observe(doc.documentElement, { childList: true, subtree: true });
  } catch (error) {
    warn('lyricsPage.observe', error);
  }

  const poll = window.setInterval(evaluate, TIMING.detectFallbackMs);

  // 立即探一次：插件可能在歌词页已经打开后才注入
  evaluate();

  return {
    get present(): boolean {
      return reported;
    },
    stop(): void {
      if (stopped) return;
      stopped = true;
      observer.disconnect();
      window.clearInterval(poll);
      debounceTimer = clearTimer(debounceTimer);
      hideTimer = clearTimer(hideTimer);
    }
  };
}
