/** 背景层：封面极低分辨率模糊 → 暗场 → 径向暗角。
 *
 * 工艺（V1，CPU 成本极低）：
 * 1. 封面 `Image` 加载后画进 24×24 canvas（浏览器双线性缩小本身就是强力模糊）；
 * 2. 该画布作为纹理铺满全屏，fragment shader 里再叠「暗场系数 + 径向暗角 + 顶部微光」；
 * 3. 顺带从 24×24 像素里提一个 accent 色（高饱和、中等亮度加权）给辉光与 UI 用。
 */
import {
  CanvasTexture,
  ClampToEdgeWrapping,
  LinearFilter,
  Mesh,
  OrthographicCamera,
  PlaneGeometry,
  Scene,
  ShaderMaterial,
  Vector3
} from 'three';
import { warn } from '../../shared/diagnostics';
import type { BeatSample } from '../../core/beat-runtime';

const VERTEX = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const FRAGMENT = /* glsl */ `
uniform sampler2D uCover;
uniform float uHasCover;
uniform vec3 uFallback;
uniform vec3 uAccent;
uniform vec2 uResolution;
uniform float uBeat;
varying vec2 vUv;

void main() {
  vec2 uv = vUv;
  vec3 cover = texture2D(uCover, uv).rgb;
  vec3 base = mix(uFallback, cover, uHasCover);

  // 去饱和：暗场电影底不该被封面原色染满
  float luma = dot(base, vec3(0.2126, 0.7152, 0.0722));
  base = mix(base, vec3(luma), 0.55);

  // 极轻的底光：整体压到接近黑，只留一点色彩信息
  vec3 color = base * 0.085;
  color += uFallback * 0.03;

  // 以封面为光源的柔和光晕（中心偏上），强度刻意压低；鼓点时轻微呼吸
  vec2 p = (uv - vec2(0.5, 0.54)) * vec2(uResolution.x / max(1.0, uResolution.y), 1.0);
  float falloff = smoothstep(1.05, 0.02, length(p));
  color += base * falloff * 0.11 * (1.0 + uBeat * 0.9);

  // 强调色微光，避免画面死黑；鼓点时加强
  color += uAccent * falloff * (0.022 + uBeat * 0.055);

  // 径向暗角（更重）
  float vignette = smoothstep(1.30, 0.20, length((uv - 0.5) * vec2(1.04, 1.0)));
  color *= 0.22 + 0.78 * vignette;

  gl_FragColor = vec4(color, 1.0);
}
`;

export interface CoverPalette {
  readonly accent: [number, number, number];
}

const FALLBACK_DARK: [number, number, number] = [0.031, 0.035, 0.047];
const FALLBACK_ACCENT: [number, number, number] = [0.62, 0.68, 0.82];

export class BackgroundLayer {
  readonly scene = new Scene();
  readonly camera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly material: ShaderMaterial;
  private readonly mesh: Mesh;
  private texture: CanvasTexture | null = null;
  private image: HTMLImageElement | null = null;
  private currentUrl = '';
  private palette: CoverPalette = { accent: FALLBACK_ACCENT };

  constructor() {
    this.texture = this.createSolidTexture(FALLBACK_DARK);
    this.material = new ShaderMaterial({
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      depthTest: false,
      depthWrite: false,
      uniforms: {
        uCover: { value: this.texture },
        uHasCover: { value: 0 },
        uFallback: { value: new Vector3(...FALLBACK_DARK) },
        uAccent: { value: new Vector3(...FALLBACK_ACCENT) },
        uResolution: { value: new Vector3(1, 1, 0) },
        uBeat: { value: 0 }
      }
    });
    this.mesh = new Mesh(new PlaneGeometry(2, 2), this.material);
    this.mesh.frustumCulled = false;
    this.scene.add(this.mesh);
  }

  get accent(): CoverPalette {
    return this.palette;
  }

  /** 鼓点呼吸：bass 慢、pulse 快，混合后驱动底光与强调色微光 */
  setBeat(beat: BeatSample): void {
    const uniform = this.material.uniforms['uBeat'];
    if (uniform === undefined) return;
    uniform.value = Math.min(1, beat.bass * 0.6 + beat.pulse * 0.45);
  }

  private createSolidTexture(color: [number, number, number]): CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 4;
    canvas.height = 4;
    const ctx = canvas.getContext('2d');
    if (ctx !== null) {
      const r = Math.round(color[0] * 255);
      const g = Math.round(color[1] * 255);
      const b = Math.round(color[2] * 255);
      ctx.fillStyle = `rgb(${String(r)}, ${String(g)}, ${String(b)})`;
      ctx.fillRect(0, 0, 4, 4);
    }
    const texture = new CanvasTexture(canvas);
    texture.minFilter = LinearFilter;
    texture.magFilter = LinearFilter;
    texture.wrapS = ClampToEdgeWrapping;
    texture.wrapT = ClampToEdgeWrapping;
    texture.generateMipmaps = false;
    return texture;
  }

  /** 换封面（同 URL 幂等） */
  setCover(url: string): void {
    if (url === this.currentUrl) return;
    this.currentUrl = url;
    if (url === '') {
      this.applyCover(null);
      return;
    }
    const image = new Image();
    this.image = image;
    image.decoding = 'async';
    image.onload = () => {
      if (this.image !== image) return;
      this.applyCover(image);
    };
    image.onerror = () => {
      if (this.image !== image) return;
      warn('background.cover', new Error(`封面加载失败: ${url}`));
      this.applyCover(null);
    };
    image.src = url;
  }

  private applyCover(image: HTMLImageElement | null): void {
    const size = 24;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (ctx === null) return;

    if (image === null) {
      ctx.fillStyle = '#08090c';
      ctx.fillRect(0, 0, size, size);
      this.commitTexture(canvas, 0);
      return;
    }

    try {
      ctx.drawImage(image, 0, 0, size, size);
    } catch (error) {
      warn('background.draw', error);
      this.commitTexture(canvas, 0);
      return;
    }
    this.commitTexture(canvas, 1);
  }

  private commitTexture(canvas: HTMLCanvasElement, hasCover: number): void {
    this.texture?.dispose();
    const texture = new CanvasTexture(canvas);
    texture.minFilter = LinearFilter;
    texture.magFilter = LinearFilter;
    texture.wrapS = ClampToEdgeWrapping;
    texture.wrapT = ClampToEdgeWrapping;
    texture.generateMipmaps = false;
    this.texture = texture;
    const coverUniform = this.material.uniforms['uCover'];
    const hasUniform = this.material.uniforms['uHasCover'];
    if (coverUniform !== undefined) coverUniform.value = texture;
    if (hasUniform !== undefined) hasUniform.value = hasCover;
    this.palette = { accent: this.extractAccent(canvas) };
    const accentUniform = this.material.uniforms['uAccent'];
    if (accentUniform !== undefined) (accentUniform.value as Vector3).set(...this.palette.accent);
  }

  /** 从低分辨率封面里挑一个"高饱和 + 中等亮度"的强调色 */
  private extractAccent(canvas: HTMLCanvasElement): [number, number, number] {
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (ctx === null) return FALLBACK_ACCENT;
    let bestScore = -1;
    let best: [number, number, number] = FALLBACK_ACCENT;
    try {
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      for (let offset = 0; offset + 3 < data.length; offset += 4) {
        const r = (data[offset] ?? 0) / 255;
        const g = (data[offset + 1] ?? 0) / 255;
        const b = (data[offset + 2] ?? 0) / 255;
        const max = Math.max(r, g, b);
        const min = Math.min(r, g, b);
        const chroma = max - min;
        const lum = (r + g + b) / 3;
        const score = chroma * 1.8 + (0.5 - Math.abs(lum - 0.5)) * 0.4;
        if (score > bestScore) {
          bestScore = score;
          best = [r, g, b];
        }
      }
    } catch (error) {
      warn('background.accent', error);
      return FALLBACK_ACCENT;
    }
    // 稍微提亮，避免强调色在暗场里看不见
    const lift = 1.35;
    return [Math.min(1, best[0] * lift), Math.min(1, best[1] * lift), Math.min(1, best[2] * lift)];
  }

  resize(width: number, height: number): void {
    const uniform = this.material.uniforms['uResolution'];
    if (uniform !== undefined) (uniform.value as Vector3).set(width, height, 0);
    this.mesh.scale.set(1, 1, 1);
    // 顶点着色器直接输出裁剪空间，尺寸只影响 shader 里的纵横比计算
  }

  dispose(): void {
    this.texture?.dispose();
    this.texture = null;
    this.image = null;
    this.mesh.geometry.dispose();
    this.material.dispose();
    this.scene.clear();
  }
}
