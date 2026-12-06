/** WebGL 渲染后端：背景层 + 歌词层。
 *
 * 相机几何约定（docs/02-架构设计.md §12）：
 *   `PerspectiveCamera(fov=35°)` 固定在 `(0, 0, dist)`，`dist = (height/2) / tan(fov/2)`
 *   → z=0 平面上 **1 世界单位 = 1 CSS 像素**，布局代码可以直接用像素思考。
 *
 * 渲染顺序：背景（正交全屏） → 歌词（透视，billboard 恒正对相机）。
 * 我们不用 three 的颜色管理：所有颜色与纹理都按 sRGB 原始值直出，
 * 这样 Canvas2D 烘出来的遮罩与 GLSL 里的颜色常量所见即所得。
 */
import {
  ColorManagement,
  Scene,
  SRGBColorSpace,
  WebGLRenderer
} from 'three';
import { warn } from '../../shared/diagnostics';
import type { LyricsDoc, SongRef } from '../../shared/types';
import type { FrameState, RenderBackend, Viewport } from '../types';
import { BackgroundLayer } from './background-layer';
import { CameraRig } from './camera-rig';
import { LyricsLayer } from './lyrics-layer';

/** 视场角（度）：越小越"电影长焦"，文字行间距被压缩得更紧凑 */
const FOV_DEG = 35;
/** 像素比上限：DPR 1.75 时用 1.5，避免 2.4M 像素的全屏填充吃满 GPU */
const MAX_PIXEL_RATIO = 1.5;
const CLEAR_COLOR = 0x06070a;
/** 歌词组对相机推拉的"反向补偿"比例：0 = 完全不补偿（文字跟着镜头放大），1 = 完全抵消 */
const LYRICS_ZOOM_COMPENSATION = 0.45;

export class GlBackend implements RenderBackend {
  readonly kind = 'gl' as const;

  private readonly renderer: WebGLRenderer;
  private readonly scene = new Scene();
  private readonly rig = new CameraRig(FOV_DEG);
  private readonly background = new BackgroundLayer();
  private readonly lyrics = new LyricsLayer();
  private readonly canvas: HTMLCanvasElement;
  private readonly onContextLost: (event: Event) => void;
  private viewport: Viewport = { width: 1, height: 1, dpr: 1 };
  private hostFontSizePx = 32;
  private disposed = false;

  constructor() {
    // 关闭 three 的颜色管理：我们全程按 sRGB 原始值算颜色
    ColorManagement.enabled = false;

    const canvas = document.createElement('canvas');
    canvas.className = 'moelyrics-stage';
    canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block';

    const renderer = new WebGLRenderer({
      canvas,
      antialias: true,
      alpha: false,
      stencil: false,
      depth: false,
      powerPreference: 'high-performance'
    });
    renderer.setClearColor(CLEAR_COLOR, 1);
    renderer.outputColorSpace = SRGBColorSpace;
    renderer.autoClear = false;

    this.renderer = renderer;
    this.canvas = canvas;
    this.scene.add(this.lyrics.object3d);

    this.onContextLost = (event: Event): void => {
      event.preventDefault();
      warn('gl.contextlost', new Error('WebGL 上下文丢失，等待恢复'));
    };
    canvas.addEventListener('webglcontextlost', this.onContextLost, false);

    // 开发期只读指标：免重启自查相机推拉是否真的在动（正式包不会挂）
    if (__DEV__) {
      (globalThis as unknown as Record<string, unknown>)['__moelyricsGL'] = {
        zoom: (): number => this.rig.zoom,
        kind: this.kind
      };
    }
  }

  mount(host: HTMLElement): void {
    if (this.disposed) return;
    host.appendChild(this.canvas);
  }

  setLyrics(doc: LyricsDoc | null): void {
    if (this.disposed) return;
    this.lyrics.setLyrics(doc);
  }

  setSong(song: SongRef | null): void {
    if (this.disposed) return;
    this.background.setCover(song?.coverUrl ?? '');
    const accent = this.background.accent.accent;
    // 辉光用"近白 + 封面色倾向"，避免封面饱和色把文字糊成棕色
    this.lyrics.setPalette({
      sung: [0.96, 0.975, 1.0],
      unsung: [0.37, 0.4, 0.48],
      glow: [
        0.74 + accent[0] * 0.26,
        0.74 + accent[1] * 0.26,
        0.80 + accent[2] * 0.20
      ]
    });
  }

  resize(viewport: Viewport): void {
    if (this.disposed) return;
    const width = Math.max(1, Math.round(viewport.width));
    const height = Math.max(1, Math.round(viewport.height));
    const pixelRatio = Math.min(viewport.dpr, MAX_PIXEL_RATIO);
    if (
      this.viewport.width === width &&
      this.viewport.height === height &&
      this.viewport.dpr === viewport.dpr
    ) {
      return;
    }
    this.viewport = { width, height, dpr: viewport.dpr };

    this.renderer.setPixelRatio(pixelRatio);
    this.renderer.setSize(width, height, false);

    // 相机基准距离由相机机位自己算，保证 z=0 平面上 1 世界单位 == 1 CSS 像素
    this.rig.resize(width, height, FOV_DEG);

    this.background.resize(width, height);
    this.lyrics.setViewport(height, this.hostFontSizePx);
    this.lyrics.setCameraDistance(this.rig.baseDistance);
  }

  render(frame: FrameState): void {
    if (this.disposed) return;
    if (frame.hostFontSizePx !== this.hostFontSizePx) {
      this.hostFontSizePx = frame.hostFontSizePx;
      this.viewport = { width: 0, height: 0, dpr: 0 }; // 强制走一次 resize 以重烘字号
    }
    this.resize(frame.viewport);
    this.rig.update(frame);
    this.lyrics.object3d.scale.setScalar(1 + (this.rig.zoom - 1) * LYRICS_ZOOM_COMPENSATION);
    this.lyrics.update(frame);
    this.background.setBeat(frame.beat);

    const renderer = this.renderer;
    renderer.clear();
    renderer.render(this.background.scene, this.background.camera);
    renderer.render(this.scene, this.rig.camera);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.canvas.removeEventListener('webglcontextlost', this.onContextLost, false);
    this.lyrics.dispose();
    this.background.dispose();
    this.rig.dispose();
    this.scene.clear();
    this.renderer.dispose();
    this.canvas.remove();
  }
}
