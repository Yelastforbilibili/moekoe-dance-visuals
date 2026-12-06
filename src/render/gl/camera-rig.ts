/** 相机机位：把节拍量变成"电影感"的镜头运动。
 *
 * 参数思路取自 Mineradio 的鼓点相机（每次冲击给一次推进然后慢慢回弹），落地幅度按"字幕可读"折算：
 * - 推拉：满冲击时前推 10%，叠加低频呼吸 3.5%；
 * - 俯仰：随冲击点头 ±1.7°；
 * - 滚转/摆头：随节拍左右交替 ±1.0° / ±0.7°；
 * - 待机呼吸：极缓的正弦俯仰，避免静止画面"死板"。
 *
 * 相机沿 z 轴摆放，`dist = height/2 / tan(fov/2)` 保证 **1 世界单位 = 1 CSS 像素**。
 * 渲染层其余部分不应再动相机，只通过 `zoom` 读出当前推拉比例。
 */
import { PerspectiveCamera } from 'three';
import type { FrameState } from '../types';

/** 满冲击时的前推比例（0.10 = 10%） */
const DOLLY_AMP = 0.1;
/** 低频推近比例：跟 bass 缓慢呼吸，不与鼓点抢节奏 */
const DOLLY_BASS_AMP = 0.035;
/** 满冲击时的俯仰幅度（弧度，≈1.72°） */
const PITCH_AMP = 0.03;
/** 满摆头时的滚转幅度（弧度，≈1.03°） */
const ROLL_AMP = 0.018;
/** 满摆头时的偏航幅度（弧度，≈0.69°） */
const YAW_AMP = 0.012;
/** 待机呼吸的俯仰幅度（弧度）与角速度（弧度/秒） */
const IDLE_PITCH_AMP = 0.0013;
const IDLE_PITCH_SPEED = 0.19;
/** 非对称平滑时间常数：冲击要"猛地推"，回位要"慢慢松" */
const K_ATTACK = 18;
const K_RELEASE = 6;

function approach(current: number, target: number, dtSec: number): number {
  const k = Math.abs(target) > Math.abs(current) ? K_ATTACK : K_RELEASE;
  const alpha = dtSec <= 0 ? 1 : 1 - Math.exp(-dtSec * k);
  return current + (target - current) * alpha;
}

export class CameraRig {
  readonly camera: PerspectiveCamera;

  private baseDist = 1000;
  private dolly = 0;
  private pitch = 0;
  private yaw = 0;
  private roll = 0;
  private idlePhase = 0;
  private lastNowMs = 0;

  constructor(fovDeg: number) {
    this.camera = new PerspectiveCamera(fovDeg, 1, 1, 8000);
    this.camera.position.set(0, 0, this.baseDist);
  }

  /** 用视口高度换算基准距离（保持 1 世界单位 = 1 CSS 像素） */
  resize(width: number, height: number, fovDeg: number): void {
    const aspect = width / Math.max(1, height);
    this.camera.aspect = aspect;
    this.camera.fov = fovDeg;
    this.camera.updateProjectionMatrix();
    this.baseDist = height / 2 / Math.tan((fovDeg * Math.PI) / 360);
    this.apply();
  }

  /** 当前推拉比例：>1 表示画面被推近（文字会变大） */
  get zoom(): number {
    return 1 / Math.max(0.2, 1 - this.dolly);
  }

  /** 相机到原点的基准距离（1 世界单位 = 1 CSS 像素的那个距离） */
  get baseDistance(): number {
    return this.baseDist;
  }

  update(frame: FrameState): void {
    const dtSec = this.lastNowMs === 0 ? 0 : Math.min(0.1, Math.max(0, (frame.nowMs - this.lastNowMs) / 1000));
    this.lastNowMs = frame.nowMs;
    this.idlePhase += dtSec * IDLE_PITCH_SPEED;

    const beat = frame.beat;
    const idle = Math.sin(this.idlePhase) * IDLE_PITCH_AMP;
    const playing = frame.playing ? 1 : 0.35;

    const targetDolly = (beat.punch * DOLLY_AMP + beat.bass * DOLLY_BASS_AMP) * playing;
    const targetPitch = beat.punch * PITCH_AMP * playing + idle;
    const targetRoll = beat.roll * ROLL_AMP * playing;
    const targetYaw = beat.roll * YAW_AMP * playing;

    this.dolly = approach(this.dolly, targetDolly, dtSec);
    this.pitch = approach(this.pitch, targetPitch, dtSec);
    this.roll = approach(this.roll, targetRoll, dtSec);
    this.yaw = approach(this.yaw, targetYaw, dtSec);
    this.apply();
  }

  reset(): void {
    this.dolly = 0;
    this.pitch = 0;
    this.yaw = 0;
    this.roll = 0;
    this.lastNowMs = 0;
    this.apply();
  }

  dispose(): void {
    this.reset();
  }

  private apply(): void {
    const dist = this.baseDist * (1 - this.dolly);
    this.camera.position.set(0, 0, dist);
    this.camera.rotation.set(this.pitch, this.yaw, this.roll);
  }
}
