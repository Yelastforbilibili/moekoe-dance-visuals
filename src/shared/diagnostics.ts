/** 诊断与错误隔离：所有可能抛错的入口都过 safe()/safeAsync()，绝不静默吞异常。 */

export type DiagnosticKind = 'boot' | 'mount' | 'unmount' | 'error' | 'warn' | 'info';

export interface Diagnostic {
  readonly kind: DiagnosticKind;
  readonly at: number;
  readonly label: string;
  readonly detail?: string;
}

export type DiagnosticListener = (diagnostic: Diagnostic) => void;

const MAX_BUFFER = 60;
const buffer: Diagnostic[] = [];
const listeners = new Set<DiagnosticListener>();

function append(kind: DiagnosticKind, label: string, detail?: string): void {
  const diagnostic: Diagnostic = {
    kind,
    at: Date.now(),
    label,
    ...(detail === undefined ? {} : { detail })
  };
  buffer.push(diagnostic);
  if (buffer.length > MAX_BUFFER) buffer.shift();
  for (const listener of listeners) {
    try {
      listener(diagnostic);
    } catch {
      // 监听器自身出错不能反过来影响上报链路
    }
  }
}

export function onDiagnostic(listener: DiagnosticListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function emitDiagnostic(kind: DiagnosticKind, label: string, detail?: string): void {
  append(kind, label, detail);
}

/** 已发生的诊断（给晚挂载的监听器补历史） */
export function diagnosticHistory(): readonly Diagnostic[] {
  return buffer;
}

export function errorText(error: unknown): string {
  if (error instanceof Error) return `${error.name}: ${error.message}`;
  if (typeof error === 'string') return error;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

export function warn(label: string, error: unknown): void {
  append('warn', label, errorText(error));
  // 诊断链路是我们唯一的错误出口，但 console 仍保留便于现场排查
  try {
    console.warn(`[moelyrics] ${label}:`, error);
  } catch {
    // console 不可用时放弃
  }
}

/** 同步安全执行：抛错 → 记录并返回 undefined */
export function safe<T>(label: string, run: () => T): T | undefined {
  try {
    return run();
  } catch (error) {
    append('error', label, errorText(error));
    return undefined;
  }
}

/** 异步安全执行：拒绝 → 记录并返回 undefined */
export async function safeAsync<T>(label: string, run: () => Promise<T>): Promise<T | undefined> {
  try {
    return await run();
  } catch (error) {
    append('error', label, errorText(error));
    return undefined;
  }
}
