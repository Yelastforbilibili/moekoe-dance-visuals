/** 公共类型约定。原则：公共 API 不出现 any；不确定的外部数据用 unknown 再收窄。 */
import type { Diagnostic } from './diagnostics';
import type { BeatSample } from '../core/beat-runtime';

/** 字级帧：CharFrame 时间是**绝对毫秒**（已由解析器把行内相对偏移加上行起点） */
export interface CharFrame {
  readonly text: string;
  readonly startMs: number;
  readonly endMs: number;
}

/** 行级帧 */
export interface LineFrame {
  readonly index: number;
  readonly startMs: number;
  readonly endMs: number;
  /** 纯文本（由字帧拼接，去掉零宽度填充） */
  readonly text: string;
  readonly chars: readonly CharFrame[];
  /** 翻译（如有） */
  readonly translated?: string;
}

/** 一整首歌的歌词模型 */
export interface LyricsDoc {
  readonly hash: string;
  readonly lines: readonly LineFrame[];
  /** KRC `[total:]`，毫秒；缺失为 null */
  readonly totalMs: number | null;
  readonly hasTranslation: boolean;
  readonly source: LyricsSourceKind;
}

/** 歌词数据源（目前只有 KRC） */
export type LyricsSourceKind = 'krc';

/** 歌曲引用（只取渲染需要的元信息） */
export interface SongRef {
  readonly hash: string;
  readonly name: string;
  readonly artist: string;
  /** 封面 URL（宿主 `current_song.img`；可能为空或已过期） */
  readonly coverUrl: string;
  /** 音频直链（宿主 `current_song.url`；带过期时间戳，只用于节拍分析的本地解码） */
  readonly audioUrl: string;
}

/** 音频真值快照（来自主世界捕获的 Audio 实例） */
export interface AudioTruth {
  /** 播放位置，毫秒 */
  readonly positionMs: number;
  /** 总时长，毫秒 */
  readonly durationMs: number;
  readonly paused: boolean;
  readonly readyState: number;
}

/** 当前行内的进度分解（对齐着色器需要的"擦除前沿"） */
export interface LineProgress {
  /** 当前字下标（-1 表示行未开始/已结束） */
  readonly charIndex: number;
  /** 当前字内部的进度 0..1 */
  readonly charRatio: number;
  /** 整行进度 0..1 */
  readonly progress01: number;
}

/** 生命周期状态 */
export type SessionState = 'idle' | 'mounting' | 'active' | 'suspended' | 'failed' | 'destroyed';

/** HUD 显示用的快照（避免渲染层直连各模块） */
export interface HudSnapshot {
  readonly state: SessionState;
  readonly positionMs: number;
  readonly durationMs: number;
  readonly playing: boolean;
  readonly lineIndex: number;
  readonly lineCount: number;
  readonly lineText: string;
  readonly charIndex: number;
  readonly charCount: number;
  readonly progress01: number;
  readonly fps: number;
  readonly audio: 'ok' | 'missing';
  readonly lyrics: 'ok' | 'pending' | 'error';
  readonly errorCount: number;
  /** 最近一帧的节拍量（调试用：验证卡点信号是否在动） */
  readonly beat: BeatSample;
  /** 当前卡点来源：audio = 离线整曲分析已接管；lyrics = 仍在用行/字时间轴 */
  readonly beatSource: 'audio' | 'lyrics' | 'none' | 'realtime';
}

/** 开发期调试句柄（仅 __DEV__ 构建挂到 window） */
export interface DevHandle {
  readonly version: string;
  snapshot(): HudSnapshot | null;
  mountCount(): number;
  /** 最近的诊断记录（环形缓冲，最多 60 条） */
  diagnostics(): readonly Diagnostic[];
  /** 开发用：按 hash 试取歌词（P2 数据层核对，不改会话状态） */
  probeLyrics(hash: string): Promise<Record<string, unknown>>;
  /** 启动预算：从 content script 起算到挂载/首帧/首行歌词的耗时（毫秒） */
  timing(): SessionTiming;
  dispose(): void;
}

/** 首帧与挂载的耗时口径（P0/P5 预算核对用，单位毫秒） */
export interface SessionTiming {
  /** content script 启动 → 现在 */
  readonly sinceStartMs: number;
  /** 移植包单次执行耗时（3.9 MB bundle 的 eval 时间；未执行时为 0） */
  readonly launchExecMs: number;
  /** content script 启动 → 本次挂载完成 */
  readonly mountMs: number;
  /** 挂载完成 → 第一个绘制帧（活性态才算） */
  readonly firstFrameMs: number;
  /** 挂载完成 → 首行歌词上屏（无歌词时为 0） */
  readonly firstLyricsMs: number;
  readonly mountCount: number;
}

/** 隔离世界 → 主世界 的控制消息 */
export type BridgeControl =
  | { readonly kind: 'hello'; readonly at: number }
  | { readonly kind: 'shutdown'; readonly reason: string }
  | { readonly kind: 'ping'; readonly at: number };

/** 主世界 → 隔离世界 的上行消息（开发诊断 + 生产期的自检应答） */
export type BridgeUp =
  | { readonly kind: 'diagnostic'; readonly label: string; readonly detail?: string }
  | { readonly kind: 'boot'; readonly info: Record<string, string> }
  | { readonly kind: 'state'; readonly state: SessionState }
  | { readonly kind: 'pong'; readonly at: number };
