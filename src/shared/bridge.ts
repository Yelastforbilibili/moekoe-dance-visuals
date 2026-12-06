/** 跨世界通道：主世界 ↔ 隔离世界。
 *
 * 宿主页面本身没有任何消息通道，两个世界共用同一个 window，所以用
 * `CustomEvent` + **JSON 字符串 detail**（不能直传对象：跨世界会被克隆/拒绝）。
 * 事件名带项目前缀，避免与宿主或其他插件冲突。
 */
import { PREFIX } from './constants';
import { warn } from './diagnostics';

export const BRIDGE_EVENTS = {
  /** 主世界 → 隔离世界 */
  toIsolated: `${PREFIX}:to-isolated`,
  /** 隔离世界 → 主世界 */
  toMain: `${PREFIX}:to-main`
} as const;

interface Envelope {
  readonly kind: string;
  readonly at: number;
  readonly payload?: unknown;
}

type Handler = (envelope: Envelope) => void;

function post(target: Window, eventName: string, kind: string, payload?: unknown): void {
  try {
    const envelope: Envelope = {
      kind,
      at: Date.now(),
      ...(payload === undefined ? {} : { payload })
    };
    target.dispatchEvent(new CustomEvent(eventName, { detail: JSON.stringify(envelope) }));
  } catch (error) {
    warn(`bridge.post:${kind}`, error);
  }
}

function listen(target: Window, eventName: string, handler: Handler): () => void {
  const onEvent = (event: Event): void => {
    const detail = (event as CustomEvent<unknown>).detail;
    if (typeof detail !== 'string') return;
    try {
      const parsed: unknown = JSON.parse(detail);
      if (
        typeof parsed === 'object' &&
        parsed !== null &&
        typeof (parsed as Envelope).kind === 'string' &&
        typeof (parsed as Envelope).at === 'number'
      ) {
        handler(parsed as Envelope);
      }
    } catch (error) {
      warn('bridge.listen.parse', error);
    }
  };
  target.addEventListener(eventName, onEvent);
  return () => target.removeEventListener(eventName, onEvent);
}

/** 主世界调用：把消息发给隔离世界 */
export function postToIsolated(target: Window, kind: string, payload?: unknown): void {
  post(target, BRIDGE_EVENTS.toIsolated, kind, payload);
}

/** 隔离世界调用：把消息发给主世界 */
export function postToMain(target: Window, kind: string, payload?: unknown): void {
  post(target, BRIDGE_EVENTS.toMain, kind, payload);
}

/** 主世界订阅来自隔离世界的消息 */
export function listenFromIsolated(target: Window, handler: Handler): () => void {
  return listen(target, BRIDGE_EVENTS.toMain, handler);
}

/** 隔离世界订阅来自主世界的消息 */
export function listenFromMain(target: Window, handler: Handler): () => void {
  return listen(target, BRIDGE_EVENTS.toIsolated, handler);
}
