/** 渲染后端选择：优先 WebGL，失败即降级到 CSS（错误隔离，绝不把异常抛给 Session）。
 *
 * 判定顺序：
 * 1. 先探测 `webgl2` → `webgl` 是否真能拿到上下文（`getContext` 返回 null 说明被驱动/策略禁用）；
 * 2. 探测通过再构造 `GlBackend`（构造里还会 `new WebGLRenderer`，失败同样兜住）；
 * 3. 任何一步失败都回退 `CssBackend`，并记一条诊断。
 */
import { warn } from '../shared/diagnostics';
import { CssBackend } from './css-backend';
import { GlBackend } from './gl/gl-backend';
import type { RenderBackend } from './types';

function canUseWebgl(): boolean {
  try {
    const probe = document.createElement('canvas');
    probe.width = 8;
    probe.height = 8;
    const context = probe.getContext('webgl2') ?? probe.getContext('webgl');
    if (context === null) return false;
    // 立刻释放探测用上下文，避免吃掉一个 WebGL context 名额
    const lose = context.getExtension('WEBGL_lose_context');
    if (lose !== null) lose.loseContext();
    return true;
  } catch (error) {
    warn('render.probe', error);
    return false;
  }
}

export function createBackend(): RenderBackend {
  if (canUseWebgl()) {
    try {
      return new GlBackend();
    } catch (error) {
      warn('render.gl', error);
    }
  }
  return new CssBackend();
}
