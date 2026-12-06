/** 适配层数据类型：我们（宿主侧）与移植层之间的唯一数据约定。
 *
 * 时间单位：移植层内部一律用**秒**（它原本直接读 `audio.currentTime`），
 * 而宿主与我们的探针产出的都是**毫秒** —— 转换只发生在 adapter 里，不要外泄。
 */

export interface MrViewport {
  readonly width: number;
  readonly height: number;
  readonly dpr: number;
}

/** 一个字的起止（秒，绝对时间） */
export interface MrChar {
  readonly char: string;
  readonly start: number;
  readonly end: number;
}

/** 一行歌词（秒，绝对时间） */
export interface MrLine {
  readonly start: number;
  readonly end: number;
  readonly text: string;
  readonly chars: readonly MrChar[];
  readonly translated?: string;
  readonly romanized?: string;
}

export interface MrLyrics {
  readonly format: 'krc' | 'lrc' | 'custom';
  readonly lines: readonly MrLine[];
  /** 整曲时长（秒），未知为 0 */
  readonly duration: number;
  readonly hasTranslation: boolean;
}

export interface MrSong {
  readonly hash: string;
  readonly title: string;
  readonly artist: string;
  /** 封面 URL（可能为空：宿主没给或已过期） */
  readonly coverUrl: string;
  /** 音频直链（只用于离线节拍分析） */
  readonly audioUrl: string;
  /** 秒 */
  readonly duration: number;
}

/** 频谱能量，全部 0..1；拿不到音频图时恒为 0（此时视觉退化，不报错） */
export interface MrSpectrum {
  readonly bass: number;
  readonly mid: number;
  readonly treble: number;
  readonly level: number;
}

export interface MrTime {
  /** 秒 */
  readonly currentTime: number;
  readonly paused: boolean;
  /** 秒 */
  readonly duration: number;
}

export type MrLogLevel = 'info' | 'warn' | 'error';

/** 移植层可见的全部外部能力。prologue.js 里的每个 stub 都只经过它取数。 */
export interface MrAdapter {
  readonly root: HTMLElement;
  readonly canvasContainer: HTMLElement;
  viewport(): MrViewport;

  /** music-tempo 脚本地址（扩展 URL），原版是 location.origin 相对路径 */
  readonly tempoScriptUrl: string;
  /** 骷髅点阵二进制地址（扩展 URL） */
  readonly skullBinUrl: string;
  /** Sonic Workshop 桥页面地址（扩展 URL），原版是 `vendor/sonic-workshop/mineradio-bridge.html` */
  readonly workshopBridgeUrl: string;

  time(): MrTime;
  spectrum(): MrSpectrum;

  song(): MrSong | null;
  lyrics(): MrLyrics | null;

  /** 与我们共用的 localStorage（D7：沿用 mineradio-* 键，旧存档可通用） */
  readonly storage: Storage;

  log(level: MrLogLevel, message: string, detail?: unknown): void;

  /** 由 prologue 注入：控制渲染循环启停 */
  runtime?: {
    setActive(active: boolean): void;
    isActive(): boolean;
  };
  /** 由 prologue 注入：返回构建期内置的 music-tempo 库 */
  musicTempo?: () => unknown;
}
