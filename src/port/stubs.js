/* ============================================================
 * stubs.js —— 宿主侧缺失标识符的替身（生成顺序：prologue → stubs → 62 模块 → epilogue）
 *
 * 依据：`build/missing-identifiers.json`（97 项）。
 * 分三类：
 *   A. 宿主 UI/网络/账号动作 —— 空实现（我们不做这些界面）
 *   B. 宿主状态位 —— 常量或可写对象（移植层会读，但不该由它们决定）
 *   C. three 内部的 typeof 探测（__THREE_DEVTOOLS__ / WebGL2ComputeRenderingContext /
 *      XRWebGLLayer）—— **不建替身**，原样保留 `typeof` 守卫
 *
 * 原则：只补「名字不存在」，不改任何语义；能返回真值的都返回中性值（false/null/0/{}）。
 * 严格模式不适用（本包整体是 sloppy mode，与原版一致）。
 * ============================================================ */

function __mrNoop() {}

/* ---------- A. 宿主动作：一律空实现 ---------- */
var hideBeatChip = __mrNoop;
var showBeatChip = __mrNoop;
var pushDesktopLyricsState = __mrNoop;
var applyDesktopLyricsState = __mrNoop;
var applyWallpaperModeState = __mrNoop;
var syncDesktopOverlayState = __mrNoop;
var notifyDesktopLyricsBeatMapReady = __mrNoop;
var applyControlGlassChromaticOffset = __mrNoop;
var syncWallpaperEngineCaptureFrameRate = __mrNoop;
var pushWallpaperState = __mrNoop;
var updateShelfCardHoverSelection = __mrNoop;
var setShelfHoverTabVisible = __mrNoop;
var openGsapModal = __mrNoop;
var closeGsapModal = __mrNoop;
var closeMiniQueue = __mrNoop;
var animateListItems = __mrNoop;
var setHomeControlsLocked = __mrNoop;
var updateEmptyHomeVisibility = __mrNoop;
var togglePlaylistPanel = __mrNoop;
var closePlaylistPanelSoft = __mrNoop;
var preparePlaylistPanelTabOnOpen = __mrNoop;
var animatePlaylistPanelCurrentTab = __mrNoop;
var switchPlaylistTab = __mrNoop;
var renderQueuePanel = __mrNoop;
var bindSmoothWheelScroll = __mrNoop;
var prepareSearchGlassBeforePeek = __mrNoop;
var updateSearchPillGlassDisplacementMap = __mrNoop;
var refreshUserPlaylists = __mrNoop;
var refreshBuiltInPlaylists = __mrNoop;
var createBuiltInPlaylist = __mrNoop;
var addTrackToBuiltInPlaylist = __mrNoop;
var playQueueAt = __mrNoop;
var queueSongNext = __mrNoop;
var queueDetailSongNext = __mrNoop;
var playSearchResult = __mrNoop;
var togglePlay = __mrNoop;
var prevTrack = __mrNoop;
var nextTrack = __mrNoop;
var toggleFullscreen = __mrNoop;
var goHome = __mrNoop;
var openProviderLogin = __mrNoop;
var showLoginModal = __mrNoop;
var closeLoginModal = __mrNoop;
var closeUserModal = __mrNoop;
var closeLocalBeatModal = __mrNoop;
var applyRestoredPlaybackProgressUi = __mrNoop;
var saveLastPlaybackSnapshot = __mrNoop;
var updateListenStatsTick = __mrNoop;
var syncPlaybackStateFromAudioEvent = __mrNoop;
var attemptAudioPlay = __mrNoop;              /* 播放由宿主负责，我们绝不代播 */
var schedulePlaybackStallRecovery = __mrNoop;
var cancelLocalBeatAnalysis = __mrNoop;
var queueStartupAutoplayAfterHomeReveal = __mrNoop;
var clearStartupAutoplayRetryTimer = __mrNoop;
var showSourceFallbackNotice = __mrNoop;
var setAlbumGaplessPlaybackContext = __mrNoop;
var clearAlbumGaplessPreload = __mrNoop;
var scheduleCuefieldAutoMixPrepare = __mrNoop;
var resetCuefieldAutoMix = __mrNoop;
var tickCuefieldAutoMix = __mrNoop;

/* 面板 HTML 里 onclick 指向、但所属模块（缓存设置 / WE 壁纸库）在排除集里：
 * 函数必须存在，否则用户点到就 ReferenceError（docs/06 §6 已把这些功能列为不搬） */
var chooseMineradioCacheRoot = __mrNoop;
var refreshMineradioCacheSettings = __mrNoop;
var restartMineradioForCachePath = __mrNoop;
var deactivateWallpaperEngineBackground = __mrNoop;
var openWallpaperEngineLibrary = __mrNoop;
var setWallpaperEngineVisualSetting = __mrNoop;

/* ---------- B. 宿主状态位 ---------- */
var desktopWindowState = {};                    /* 桌面歌词窗口：永远未开 */
var desktopWallpaperRuntimeState = {};
var playlistPanelDetailState = {};               /* 歌单详情未开 → 里面不会有 playlist */
var platformMeta = { netease: {}, qq: {}, kugou: {}, qishui: {}, spotify: {} };
var desktopFullscreenActive = false;
var loginGuideAnimating = false;
var cuefieldAutoMixExecuting = false;
var cuefieldAutoMixPreparedAudio = null;

function getDesktopWindowApi() { return null; }
function hasProviderSvip() { return false; }
function hasPlatformLogin() { return false; }
function hasAnyPlatformLogin() { return false; }
function platformStatus() { return { provider: '', loggedIn: false, label: '未登录' }; }
function isSameTitleArtist() { return false; }
function playbackMediaMatchesCurrentQueueItem() { return false; }
function isSideShelfFocusHit() { return false; }
function isUploadImportActive() { return false; }
function albumGaplessDefaultEnabledForContext() { return false; }
function resolveAlbumGaplessPlaybackData() { return null; }
function neteasePlaybackMatchQuery() { return ''; }
function desktopWallpaperErrorLabel() { return ''; }
function readLocalBeatMapCache() { return null; }
function readLocalBeatPrefs() { return {}; }
function loadListenStatsState() { return null; }
function unpackLocalBeatMap(value) { return value; }
function packLocalBeatMap(value) { return value; }
function normalizeControlGlassChromaticOffset(value) { return value; }
function currentResumeSeconds(fallback) { return typeof fallback === 'number' ? fallback : 0; }
function queueItemKey(item) {
  if (!item) return '';
  return String(item.hash || item.id || item.songmid || item.fileHash || '');
}
function artistNameParts(name) {
  var text = name == null ? '' : String(name);
  return { artist: '', title: text };
}

/* ---------- C. 摄像头手势（D：不搬手势，但模块在集合里） ---------- */
function Hands() {}
function Camera() {}
