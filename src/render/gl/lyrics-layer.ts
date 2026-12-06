/** 歌词图层：把歌词行烘焙成贴图平面，用着色器做逐字擦除 + 静态辉光。
 *
 * 设计要点（docs/02-架构设计.md §12）：
 * - 1 世界单位 = 1 CSS 像素（由 gl-backend 的相机建立），所以平面尺寸直接吃画布像素；
 * - 擦除前沿在片元着色器里算：`filled = 1 - smoothstep(uProgress, uProgress + uFeather, p)`，
 *   p 是"文字横向归一化坐标"，uProgress 由字时间实时算出；
 * - 全项目唯一缓动 = smoothstep；滚动位移用平滑跟随（非 CSS transition）。
 */
import {
  AdditiveBlending,
  CanvasTexture,
  DoubleSide,
  Group,
  Mesh,
  PlaneGeometry,
  ShaderMaterial,
  Vector3
} from 'three';
import type { LineFrame, LyricsDoc } from '../../shared/types';
import { bakeLine, releaseBaked, type BakedLine, type TextStyle } from './text-baker';
import type { FrameState } from '../types';
import { warn } from '../../shared/diagnostics';

const FONT_STACK = '"Microsoft YaHei", "PingFang SC", "Source Han Sans SC", system-ui, sans-serif';

const TEXT_VERTEX = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const TEXT_FRAGMENT = /* glsl */ `
uniform sampler2D uMask;
uniform float uProgress;
uniform float uFeather;
uniform float uTextMin;
uniform float uTextMax;
uniform vec3 uColorSung;
uniform vec3 uColorUnsung;
uniform vec3 uGlowColor;
uniform float uOpacity;
uniform float uActive;
varying vec2 vUv;

void main() {
  float mask = texture2D(uMask, vUv).a;
  if (mask <= 0.004) discard;
  float span = max(0.0001, uTextMax - uTextMin);
  float p = clamp((vUv.x - uTextMin) / span, 0.0, 1.0);
  float filled = 1.0 - smoothstep(uProgress, uProgress + uFeather, p);
  vec3 color = mix(uColorUnsung, uColorSung, filled);
  float edge = (1.0 - smoothstep(0.0, uFeather * 2.6, abs(p - uProgress))) * uActive;
  color += uGlowColor * edge * 0.42;
  gl_FragColor = vec4(color, mask * uOpacity);
}
`;

const GLOW_FRAGMENT = /* glsl */ `
uniform sampler2D uGlow;
uniform vec3 uGlowColor;
uniform float uStrength;
varying vec2 vUv;

void main() {
  float a = texture2D(uGlow, vUv).a;
  if (a <= 0.004) discard;
  gl_FragColor = vec4(uGlowColor, a * uStrength);
}
`;

interface Slot {
  readonly root: Group;
  readonly textMesh: Mesh<PlaneGeometry, ShaderMaterial>;
  readonly glowMesh: Mesh<PlaneGeometry, ShaderMaterial>;
  /** 外层光晕（同一张辉光贴图放大 1.4 倍 + 低强度，模拟两级 bloom） */
  readonly haloMesh: Mesh<PlaneGeometry, ShaderMaterial>;
  baked: BakedLine | null;
  /** 当前烘焙对应的缓存键（index:fontPx:factor），变化则重烘 */
  bakedKey: string;
  /** 成为"当前行"之后的秒数（入场动画用） */
  ageSec: number;
  /** 这一行是不是当前行（用于检测"刚成为当前行"） */
  current: boolean;
  /** 入场方向（+1 从下往上浮，-1 从上往下落），逐行交替 */
  enterSign: number;
}

interface Palette {
  readonly sung: [number, number, number];
  readonly unsung: [number, number, number];
  readonly glow: [number, number, number];
}

const DEFAULT_PALETTE: Palette = {
  sung: [0.96, 0.975, 1.0],
  unsung: [0.37, 0.4, 0.48],
  glow: [1.0, 0.62, 0.42]
};

const VISIBLE_RADIUS = 2;
const FEATHER_CHAR = 0.03;
const FEATHER_LINE = 0.055;
/** 当前行入场动画时长（秒）：位移与缩放一起收敛 */
const ENTER_SEC = 0.42;
/** 入场时的纵向位移（CSS 像素） */
const ENTER_OFFSET_PX = 16;
/** 每离开当前行一格，就后退多少像素（3D 舞台纵深，透视会让远处行自动变小） */
const DEPTH_PER_ROW = 165;
/** 当前行额外向镜头贴近的像素（"唱到眼前"） */
const CURRENT_Z_BOOST = 34;
/** 待机摆动幅度（弧度）与角速度（弧度/秒）：整片歌词墙缓慢呼吸 */
const SWAY_YAW_AMP = 0.018;
const SWAY_PITCH_AMP = 0.008;
const SWAY_SPEED = 0.21;

/** 标准 smoothstep：全项目唯一缓动 */
function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge0 === edge1) return x < edge0 ? 0 : 1;
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function makeTextMaterial(): ShaderMaterial {
  return new ShaderMaterial({
    vertexShader: TEXT_VERTEX,
    fragmentShader: TEXT_FRAGMENT,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    side: DoubleSide,
    uniforms: {
      uMask: { value: null as CanvasTexture | null },
      uProgress: { value: 1 },
      uFeather: { value: FEATHER_CHAR },
      uTextMin: { value: 0 },
      uTextMax: { value: 1 },
      uColorSung: { value: new Vector3(...DEFAULT_PALETTE.sung) },
      uColorUnsung: { value: new Vector3(...DEFAULT_PALETTE.unsung) },
      uGlowColor: { value: new Vector3(...DEFAULT_PALETTE.glow) },
      uOpacity: { value: 1 },
      uActive: { value: 0 }
    }
  });
}

function makeGlowMaterial(): ShaderMaterial {
  return new ShaderMaterial({
    vertexShader: TEXT_VERTEX,
    fragmentShader: GLOW_FRAGMENT,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    blending: AdditiveBlending,
    side: DoubleSide,
    uniforms: {
      uGlow: { value: null as CanvasTexture | null },
      uGlowColor: { value: new Vector3(...DEFAULT_PALETTE.glow) },
      uStrength: { value: 0.22 }
    }
  });
}

export class LyricsLayer {
  private readonly group = new Group();
  private readonly slots = new Map<number, Slot>();
  private doc: LyricsDoc | null = null;
  private fontPx = 40;
  private hostFontFactor = 1;
  private scrollPos = -1;
  private swayPhase = 0;
  private cameraDistance = 1245;
  private palette: Palette = DEFAULT_PALETTE;
  private lastNowMs = 0;

  constructor() {
    this.group.position.set(0, 0, 0);
  }

  get object3d(): Group {
    return this.group;
  }

  setPalette(palette: Palette): void {
    this.palette = palette;
    for (const slot of this.slots.values()) this.applyPalette(slot);
  }

  setLyrics(doc: LyricsDoc | null): void {
    if (this.doc === doc) return;
    this.doc = doc;
    this.clearSlots();
    this.scrollPos = -1;
  }

  /** 相机到原点的距离（由后端在 resize 时同步过来，用于透视补偿） */
  setCameraDistance(distance: number): void {
    this.cameraDistance = Math.max(1, distance);
  }

  /** 视口或宿主字号变化时重设字号（会导致重新烘焙） */
  setViewport(viewportHeight: number, hostFontSizePx: number): void {
    const factor = Math.min(1.25, Math.max(0.85, hostFontSizePx / 32));
    const next = Math.round(Math.min(54, Math.max(26, viewportHeight * 0.062)) * factor);
    this.hostFontFactor = factor;
    if (next === this.fontPx) return;
    this.fontPx = next;
    this.clearSlots();
  }

  private styleFor(fontPx: number): TextStyle {
    return { fontPx, weight: 600, fontStack: FONT_STACK };
  }

  private bakeKey(index: number, fontPx: number): string {
    return `${String(index)}:${String(fontPx)}:${this.hostFontFactor.toFixed(2)}`;
  }

  private createSlot(): Slot {
    const textMaterial = makeTextMaterial();
    const glowMaterial = makeGlowMaterial();
    const haloMaterial = makeGlowMaterial();
    const textMesh = new Mesh(new PlaneGeometry(1, 1), textMaterial);
    const glowMesh = new Mesh(new PlaneGeometry(1, 1), glowMaterial);
    const haloMesh = new Mesh(new PlaneGeometry(1, 1), haloMaterial);
    glowMesh.renderOrder = 41;
    textMesh.renderOrder = 43;
    haloMesh.renderOrder = 40;
    const root = new Group();
    root.add(haloMesh);
    root.add(glowMesh);
    root.add(textMesh);
    this.group.add(root);
    return {
      root,
      textMesh,
      glowMesh,
      haloMesh,
      baked: null,
      bakedKey: '',
      ageSec: ENTER_SEC,
      current: false,
      enterSign: 1
    };
  }

  private ensureSlot(index: number): Slot {
    const existing = this.slots.get(index);
    if (existing !== undefined) return existing;
    const slot = this.createSlot();
    this.slots.set(index, slot);
    return slot;
  }

  private applyPalette(slot: Slot): void {
    const textUniforms = slot.textMesh.material.uniforms;
    const sung = textUniforms['uColorSung'];
    const unsung = textUniforms['uColorUnsung'];
    const glow = textUniforms['uGlowColor'];
    if (sung !== undefined) (sung.value as Vector3).set(...this.palette.sung);
    if (unsung !== undefined) (unsung.value as Vector3).set(...this.palette.unsung);
    if (glow !== undefined) (glow.value as Vector3).set(...this.palette.glow);
    const glowUniform = slot.glowMesh.material.uniforms['uGlowColor'];
    if (glowUniform !== undefined) (glowUniform.value as Vector3).set(...this.palette.glow);
    const haloUniform = slot.haloMesh.material.uniforms['uGlowColor'];
    if (haloUniform !== undefined) (haloUniform.value as Vector3).set(...this.palette.glow);
  }

  private assignBaked(slot: Slot, baked: BakedLine, key: string): void {
    slot.baked = baked;
    slot.bakedKey = key;
    const textUniforms = slot.textMesh.material.uniforms;
    const maskUniform = textUniforms['uMask'];
    const textMinUniform = textUniforms['uTextMin'];
    const textMaxUniform = textUniforms['uTextMax'];
    if (maskUniform !== undefined) maskUniform.value = baked.texture;
    if (textMinUniform !== undefined) textMinUniform.value = baked.textMin;
    if (textMaxUniform !== undefined) textMaxUniform.value = baked.textMax;
    const glowUniform = slot.glowMesh.material.uniforms['uGlow'];
    if (glowUniform !== undefined) glowUniform.value = baked.glowTexture;
    const haloUniform = slot.haloMesh.material.uniforms['uGlow'];
    if (haloUniform !== undefined) haloUniform.value = baked.haloTexture;
    slot.textMesh.scale.set(1, 1, 1);
    slot.glowMesh.scale.set(1, 1, 1);
    slot.haloMesh.scale.set(1, 1, 1);
    slot.textMesh.geometry.dispose();
    slot.textMesh.geometry = new PlaneGeometry(baked.widthPx, baked.heightPx);
    slot.glowMesh.geometry.dispose();
    slot.glowMesh.geometry = new PlaneGeometry(baked.widthPx * 1.04, baked.heightPx * 1.04);
    slot.haloMesh.geometry.dispose();
    slot.haloMesh.geometry = new PlaneGeometry(baked.widthPx * 1.16, baked.heightPx * 1.16);
    this.applyPalette(slot);
  }

  private clearSlots(): void {
    for (const slot of this.slots.values()) {
      if (slot.baked !== null) releaseBaked(slot.baked);
      slot.baked = null;
      slot.root.visible = false;
    }
  }

  /** 每帧更新（fontPx/视口已由 setViewport 设定） */
  update(frame: FrameState): void {
    const doc = this.doc;
    if (doc === null || frame.lineIndex < 0) {
      this.group.visible = false;
      return;
    }
    this.group.visible = true;

    const dtSec =
      this.lastNowMs === 0 ? 0.016 : Math.min(0.1, Math.max(0, (frame.nowMs - this.lastNowMs) / 1000));
    this.lastNowMs = frame.nowMs;
    this.swayPhase += dtSec * SWAY_SPEED;
    // 整片歌词墙的待机摆动：极其缓慢，只为让静止画面"活着"
    this.group.rotation.set(Math.sin(this.swayPhase) * SWAY_PITCH_AMP, Math.sin(this.swayPhase * 0.73) * SWAY_YAW_AMP, 0);

    const singleMode = frame.displayMode === 'single';
    const currentIndex = frame.lineIndex;
    const targetScroll = currentIndex;
    if (this.scrollPos < 0) this.scrollPos = targetScroll;
    // 平滑跟随（约 220ms 收敛），位移不做线性硬切
    this.scrollPos += (targetScroll - this.scrollPos) * 0.18;

    const lineStep = this.fontPx * 2.1;
    const centerY = 0;

    const wanted = new Set<number>();
    const from = singleMode ? currentIndex : currentIndex - VISIBLE_RADIUS;
    const to = singleMode ? currentIndex : currentIndex + VISIBLE_RADIUS;

    for (let index = from; index <= to; index += 1) {
      if (index < 0 || index >= doc.lines.length) continue;
      const line = doc.lines[index];
      if (line === undefined) continue;
      wanted.add(index);
      const slot = this.ensureSlot(index);
      slot.root.visible = true;

      const key = this.bakeKey(index, this.fontPx);
      if (slot.baked === null || slot.bakedKey !== key) {
        const baked = this.bakeSafely(line, this.fontPx);
        if (baked === null) {
          slot.root.visible = false;
          continue;
        }
        this.assignBaked(slot, baked, key);
      }

      const baked = slot.baked;
      if (baked === null) continue;

      const isCurrent = index === currentIndex;
      if (isCurrent) {
        if (!slot.current) {
          slot.current = true;
          slot.ageSec = 0;
          slot.enterSign = -slot.enterSign;
        } else {
          slot.ageSec = Math.min(ENTER_SEC, slot.ageSec + dtSec);
        }
      } else if (slot.current) {
        slot.current = false;
        slot.ageSec = ENTER_SEC;
      }

      // 入场：位移 + 缩放 + 亮度一起用 smoothstep 收敛（全项目唯一缓动）
      const enterA = smoothstep(0, 1, slot.ageSec / ENTER_SEC);
      const enterOffset = isCurrent ? (1 - enterA) * ENTER_OFFSET_PX * slot.enterSign : 0;
      // 唱到后面轻微上浮，像"句子被唱出去"
      const progressLift = isCurrent ? -frame.progress01 * 3 : 0;
      const rowOffset = index - this.scrollPos;
      const depthAbs = Math.abs(rowOffset) * DEPTH_PER_ROW;
      // 透视补偿：让远处行在世界坐标里往外撑开，屏幕上每行的间距保持恒定，
      // 于是"变小"只体现在字号上（后退的墙），不会互相叠压。
      const spread = 1 + depthAbs / this.cameraDistance;
      const y = centerY - rowOffset * lineStep * spread + enterOffset + progressLift;
      const z = isCurrent ? -depthAbs + CURRENT_Z_BOOST * enterA : -depthAbs;
      slot.root.position.set(0, y, z);

      const distance = Math.abs(index - this.scrollPos);
      const textUniforms = slot.textMesh.material.uniforms;
      const glowUniforms = slot.glowMesh.material.uniforms;

      if (isCurrent) {
        // 当前行：节拍驱动的轻微呼吸（bass 慢、pulse 快），幅度克制以免字幕抖动
        slot.root.scale.setScalar(0.965 + enterA * 0.045 + frame.beat.bass * 0.02);
        textUniforms['uProgress']!.value = this.progressFor(frame, baked, line);
        textUniforms['uFeather']!.value = frame.highlightMode === 'char' ? FEATHER_CHAR : FEATHER_LINE;
        textUniforms['uOpacity']!.value = 0.72 + enterA * 0.28;
        textUniforms['uActive']!.value = enterA;
        // 辉光：静态 0.22 + 鼓点瞬时提亮（pulse 主、bass 辅）
        const glowStrength = (0.22 + frame.beat.pulse * 0.42 + frame.beat.bass * 0.1) * (0.55 + enterA * 0.45);
        glowUniforms['uStrength']!.value = glowStrength;
        slot.haloMesh.material.uniforms['uStrength']!.value = glowStrength * 0.42;
      } else {
        slot.root.scale.setScalar(1);
        // 已唱过的行整行点亮，未到的行保持未唱色
        const sungThrough = index < currentIndex;
        textUniforms['uProgress']!.value = sungThrough ? 1.2 : -0.2;
        textUniforms['uFeather']!.value = FEATHER_LINE;
        textUniforms['uOpacity']!.value = Math.max(0.1, 0.42 - distance * 0.14);
        textUniforms['uActive']!.value = 0;
        const ambient = 0.05 + frame.beat.bass * 0.03;
        glowUniforms['uStrength']!.value = ambient;
        slot.haloMesh.material.uniforms['uStrength']!.value = ambient * 0.35;
      }
    }

    for (const [index, slot] of this.slots) {
      if (wanted.has(index)) continue;
      if (slot.baked !== null) releaseBaked(slot.baked);
      slot.baked = null;
      slot.bakedKey = '';
      slot.current = false;
      slot.ageSec = ENTER_SEC;
      slot.root.visible = false;
    }
  }

  private bakeSafely(line: LineFrame, fontPx: number): BakedLine | null {
    try {
      const baked = bakeLine(document, line, this.styleFor(fontPx));
      return baked;
    } catch (error) {
      warn('lyrics.bake', error);
      return null;
    }
  }

  /** 擦除前沿（画布归一化坐标） */
  private progressFor(frame: FrameState, baked: BakedLine, line: LineFrame): number {
    if (frame.highlightMode === 'line') {
      return Math.min(1.2, frame.progress01 * 1.2);
    }
    const charCount = line.chars.length;
    if (charCount === 0) return frame.progress01;
    const index = Math.min(Math.max(0, frame.charIndex), charCount - 1);
    const start = baked.stops[index] ?? baked.textMin;
    const end = baked.stops[index + 1] ?? baked.textMax;
    const p0 = (start - baked.textMin) / Math.max(1e-4, baked.textMax - baked.textMin);
    const p1 = (end - baked.textMin) / Math.max(1e-4, baked.textMax - baked.textMin);
    const ratio = Math.min(1, Math.max(0, frame.charRatio));
    return p0 + (p1 - p0) * ratio;
  }

  dispose(): void {
    this.clearSlots();
    for (const slot of this.slots.values()) {
      slot.textMesh.geometry.dispose();
      slot.glowMesh.geometry.dispose();
      slot.haloMesh.geometry.dispose();
      slot.textMesh.material.dispose();
      slot.glowMesh.material.dispose();
      slot.haloMesh.material.dispose();
      this.group.remove(slot.root);
    }
    this.slots.clear();
    this.doc = null;
  }
}
