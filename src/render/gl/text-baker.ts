/** 把一行歌词烘焙成两张纹理：alpha 遮罩（用于逐字擦除）+ 辉光贴图。
 *
 * 只做"文字 → 纹理"这一件事，不涉及 three 场景（除 CanvasTexture 载体）。
 * 关键点（docs/02-架构设计.md §12）：
 * - 用 Canvas2D 逐字绘制并 `measureText` 实测每个字的横向位置，得到字边界 stops；
 * - 加对称 padding，辉光模糊不会被画布边缘截断；
 * - `stops` / `textMin` / `textMax` 全部用**画布宽度归一化**的坐标，
 *   这样 shader 里 `p = (uv.x - uTextMin) / (uTextMax - uTextMin)` 与擦除进度天然同坐标系。
 */
import { CanvasTexture, LinearFilter, ClampToEdgeWrapping, SRGBColorSpace } from 'three';
import type { LineFrame } from '../../shared/types';
import { warn } from '../../shared/diagnostics';

export interface TextStyle {
  readonly fontPx: number;
  readonly weight: number;
  readonly fontStack: string;
}

export interface BakedLine {
  readonly texture: CanvasTexture;
  readonly glowTexture: CanvasTexture;
  /** 极软外层光晕（大半径模糊），用于电影感 bloom */
  readonly haloTexture: CanvasTexture;
  /** 文字左右边界（画布归一化） */
  readonly textMin: number;
  readonly textMax: number;
  /** 每个字起始位置（画布归一化），长度 = chars.length + 1 */
  readonly stops: readonly number[];
  /** 画布像素尺寸（= 平面世界尺寸，1 世界单位 = 1 CSS 像素） */
  readonly widthPx: number;
  readonly heightPx: number;
  readonly line: LineFrame;
}

const PADDING_PX = 40;
/** 内层辉光：贴着字形的亮边 */
const GLOW_LAYERS = [
  { blur: 12, alpha: 0.46 },
  { blur: 26, alpha: 0.3 }
] as const;
/** 外层光晕：大半径模糊，只留氛围不留字形（否则会出现重影） */
const HALO_LAYERS = [
  { blur: 30, alpha: 0.38 },
  { blur: 64, alpha: 0.24 }
] as const;

function createCanvas(doc: Document, width: number, height: number): HTMLCanvasElement {
  const canvas = doc.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  return canvas;
}

function context2d(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const ctx = canvas.getContext('2d');
  if (ctx === null) throw new Error('2d context 不可用');
  return ctx;
}

function toTexture(canvas: HTMLCanvasElement): CanvasTexture {
  const texture = new CanvasTexture(canvas);
  texture.minFilter = LinearFilter;
  texture.magFilter = LinearFilter;
  texture.wrapS = ClampToEdgeWrapping;
  texture.wrapT = ClampToEdgeWrapping;
  texture.generateMipmaps = false;
  texture.colorSpace = SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

/** 逐字绘制到画布，同时记录每个字的横向起点 */
function drawChars(
  ctx: CanvasRenderingContext2D,
  chars: readonly string[],
  originX: number,
  centerY: number,
  canvasWidth: number
): { stops: number[]; endX: number } {
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillStyle = '#ffffff';
  const stops: number[] = [];
  let x = originX;
  for (const char of chars) {
    stops.push(x / canvasWidth);
    ctx.fillText(char, x, centerY);
    x += ctx.measureText(char).width;
  }
  stops.push(x / canvasWidth);
  return { stops, endX: x };
}

/** 烘焙一行歌词 */
export function bakeLine(doc: Document, line: LineFrame, style: TextStyle): BakedLine {
  const font = `${String(style.weight)} ${String(style.fontPx)}px ${style.fontStack}`;

  // 先用测量用画布算宽度
  const measureCanvas = createCanvas(doc, 1, 1);
  const measureCtx = context2d(measureCanvas);
  measureCtx.font = font;
  const charTexts = line.chars.map((char) => char.text);
  const text = line.chars.length > 0 ? charTexts.join('') : line.text;
  const measured = measureCtx.measureText(text).width;

  const width = Math.ceil(measured + PADDING_PX * 2);
  const height = Math.ceil(style.fontPx * 1.75);

  const mask = createCanvas(doc, width, height);
  const maskCtx = context2d(mask);
  maskCtx.font = font;
  const { stops, endX } = drawChars(maskCtx, charTexts, PADDING_PX, height / 2, width);

  // 辉光：多级递增半径模糊叠加（加法混合）
  const glow = createCanvas(doc, width, height);
  const glowCtx = context2d(glow);
  glowCtx.globalCompositeOperation = 'lighter';
  glowCtx.drawImage(mask, 0, 0);
  for (const layer of GLOW_LAYERS) {
    glowCtx.globalAlpha = layer.alpha;
    glowCtx.filter = `blur(${String(layer.blur)}px)`;
    glowCtx.drawImage(mask, 0, 0);
  }
  glowCtx.filter = 'none';
  glowCtx.globalAlpha = 1;

  // 外层光晕：只画模糊层，不放原始字形，避免"重影字"
  const halo = createCanvas(doc, width, height);
  const haloCtx = context2d(halo);
  haloCtx.globalCompositeOperation = 'lighter';
  for (const layer of HALO_LAYERS) {
    haloCtx.globalAlpha = layer.alpha;
    haloCtx.filter = `blur(${String(layer.blur)}px)`;
    haloCtx.drawImage(mask, 0, 0);
  }
  haloCtx.filter = 'none';
  haloCtx.globalAlpha = 1;

  return {
    texture: toTexture(mask),
    glowTexture: toTexture(glow),
    haloTexture: toTexture(halo),
    textMin: PADDING_PX / width,
    textMax: Math.min(1, (endX + 2) / width),
    stops,
    widthPx: width,
    heightPx: height,
    line
  };
}

/** 释放烘焙结果（纹理 + 其 canvas 由 GC 处理，但显式 dispose 纹理更稳） */
export function releaseBaked(baked: BakedLine): void {
  try {
    baked.texture.dispose();
    baked.glowTexture.dispose();
    baked.haloTexture.dispose();
  } catch (error) {
    warn('textBaker.release', error);
  }
}
