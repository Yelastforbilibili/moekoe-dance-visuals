/** 全局常量：命名前缀、宿主选择器、时序参数。改这里的值即可整体改名。 */

export const PREFIX = 'moelyrics';

/** 覆盖层根节点 id（页面里唯一可识别我们的标志） */
export const OVERLAY_ID = `${PREFIX}-overlay`;

/** 高于宿主歌词浮层（z-index 100）且留足余量 */
export const OVERLAY_Z_INDEX = 2147483000;

/**
 * 宿主官方 DOM 选择器。
 * 全部取自宿主自己的 onboardingGuide / 模板，属"宿主公开界面结构"；
 * 不读 data-v-* 哈希（随构建变化），不依赖内部状态。
 */
export const SELECTORS = {
  /** 歌词页浮层存在性判据（宿主 `PlayerControl.vue` 的 v-if 容器） */
  lyricsBg: '.lyrics-bg',
  lyricsScreen: '.lyrics-screen',
  lyricsContainer: '#lyrics-container',
  /** 官方关闭按钮 */
  closeBtn: '.close-btn',
  lineGroup: '.line-group',
  currentLineGroup: '.line-group.current-line-group',
  char: '.char',
  charLit: '.char.highlight',
  progress: '.lyrics-screen .progress',
  durationText: '.lyrics-screen .duration',
  currentTimeText: '.lyrics-screen .current-time',
  songTitle: '.song-details .song-title',
  songArtist: '.song-details .artist',
  climaxPoint: '.climax-point'
} as const;

/** 宿主 localStorage 键（同源可读，用于取当前歌曲元信息） */
export const HOST_STORAGE_KEYS = {
  currentSong: 'current_song',
  /* 宿主把整条播放队列持久化在这里：`{ queue: [{ id, hash, name, img, author, timeLength }] }`（实测 96 首） */
  musicQueue: 'MusicQueue',
  playerProgress: 'player_progress',
  settings: 'settings',
  fullscreenLyricsSettings: 'fullscreen-lyrics-settings'
} as const;

export const TIMING = {
  /** 歌词页存在性兜底轮询（MutationObserver 之外的保险） */
  detectFallbackMs: 1000,
  /** 判定"不存在"前的确认窗口（宿主离场动画 300ms） */
  hostLostConfirmMs: 300,
  /** MutationObserver 抖动合并窗口 */
  detectDebounceMs: 50,
  /** 扩展上下文自检间隔（检测被禁用/卸载/刷新） */
  selfCheckMs: 2000,
  /** 时钟允许外推的最大时长，超过即视为失联 */
  clockExtrapolateMaxMs: 120,
  /** 探针失联多久后判定会话不可用 */
  probeLostMs: 1500,
  /** HUD 刷新节流 */
  hudRefreshMs: 250,
  /** 歌曲变化兜底比对间隔 */
  songPollMs: 1000
} as const;

export const DEFAULT_STORAGE_PREFIX = `${PREFIX}:`;
