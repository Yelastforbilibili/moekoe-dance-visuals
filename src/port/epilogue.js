/* ============================================================
 * epilogue.js —— 62 模块执行完之后的状态桥（生成顺序：prologue → stubs → 模块 → 预设 → epilogue）
 *
 * 为什么需要它：移植层把播放态存在**函数作用域里的 var**（`00-state/00-core-stores.js:6,23`）：
 *   var audio = null, …;                 // 原版是页面里的 <audio> 元素
 *   var lyricsLines = [], …;
 *   var playlist = [], playQueue = [], currentIdx = -1, playing = false;
 * 这些名字在 IIFE 外不可见，所以由本文件在**同一作用域内**开一组写入口交给适配层。
 * 只做「赋值 + 读取」，不改任何算法。
 * ============================================================ */

MR.state = {
  /* 播放器元素替身：移植层所有时钟都读 `audio.currentTime`（秒）。
   * 注意 11-main-loop.js:474 是**无保护**读取，所以在激活渲染循环之前必须先 bind，否则会抛。 */
  bindAudio: function (element) {
    audio = element;
    return audio;
  },
  getAudio: function () {
    return audio;
  },

  /* 队列 / 当前曲 / 播放态 */
  setQueue: function (queue, index) {
    playQueue = Array.isArray(queue) ? queue : [];
    currentIdx = typeof index === 'number' && isFinite(index) ? index : -1;
  },
  getQueue: function () {
    return { playQueue: playQueue, currentIdx: currentIdx };
  },
  setPlaying: function (value) {
    playing = value === true;
  },
  isPlaying: function () {
    return playing === true;
  },

  /* 歌词：走原版的两步（setOriginalLyricsState → applyOriginalLyricsState），
   * 后者内部会 renderLyrics() 把行/字/译文铺到舞台上——直接给 lyricsLines 赋值是不会渲染的。
   * 行形状与 `06-lyrics/00-lyrics-fetch-parse.js:630` 一致：{t, duration, text, words, charCount, source}（秒）。 */
  setLyrics: function (lines, translations, nativeKaraoke) {
    var safeLines = Array.isArray(lines) ? lines : [];
    var safeTrans = Array.isArray(translations) ? translations : [];
    lyricsLines = safeLines;
    lyricsTranslationLines = safeTrans;
    lyricsHasNativeKaraoke = nativeKaraoke === true;
    var timingSource = nativeKaraoke === true ? 'yrc-word' : safeLines.length ? 'yrc-line' : 'fallback';
    lyricsTimingSource = timingSource;
    try {
      if (typeof setOriginalLyricsState === 'function') {
        setOriginalLyricsState(safeLines, nativeKaraoke === true, timingSource, safeTrans, safeTrans.length ? 'translation' : 'none');
      }
      if (typeof applyOriginalLyricsState === 'function') {
        applyOriginalLyricsState({ immediate: true });
      }
    } catch (error) {
      MR.log('warn', 'state.setLyrics: ' + (error && error.message ? error.message : error));
    }
    return safeLines.length;
  },

  /* 原版在「播放恢复」和「轻量轨升级」时，会把整曲预热成完整图层（readability 描边 + 每行 glow），
   * 但它是从自己的播放事件链里触发的；我们是外部注入歌词，那条链不会走，
   * 于是常驻行一直停在 textOnly（只有 primary 层）—— 表现就是没有描边层、也没有每行辉光。
   * 这里显式补调原版入口，不新写逻辑：
   *   vendor/mineradio/modules/02-visual/14-stage-lyrics-rendering.js:3054 markStageLyricsPlaybackResume
   *   同文件 :670 requestStageLyricLightweightUpgrade → :640 scheduleStageLyricFullTrackWarmup */
  warmupLyricsLayers: function (reason) {
    var out = { resume: false, upgrade: false, error: null };
    var label = reason || 'moelyrics';
    try {
      if (typeof markStageLyricsPlaybackResume === 'function') {
        markStageLyricsPlaybackResume(label);
        out.resume = true;
      }
    } catch (error) {
      out.error = String((error && error.message) || error);
      MR.log('warn', 'state.warmupLyricsLayers(resume): ' + out.error);
    }
    try {
      if (typeof requestStageLyricLightweightUpgrade === 'function') {
        out.upgrade = requestStageLyricLightweightUpgrade(label, 132) === true;
      }
    } catch (error) {
      out.error = String((error && error.message) || error);
      MR.log('warn', 'state.warmupLyricsLayers(upgrade): ' + out.error);
    }
    return out;
  },
  getLyrics: function () {
    return {
      lines: lyricsLines,
      translations: lyricsTranslationLines,
      nativeKaraoke: lyricsHasNativeKaraoke === true,      visible: lyricsVisible === true,
      timingSource: lyricsTimingSource
    };
  },

  /* 频谱：P0 无音频图，先全部为 0（视觉会退化，但不报错）；P3 接离线分析后由这里推 */
  setAnalyser: function (node) {
    analyser = node;
  },
  setBands: function (values) {
    if (!values) return;
    if (isFinite(values.bass)) bass = Math.max(0, Math.min(1, values.bass));
    if (isFinite(values.mid)) mid = Math.max(0, Math.min(1, values.mid));
    if (isFinite(values.treble)) treble = Math.max(0, Math.min(1, values.treble));
    if (isFinite(values.energy)) audioEnergy = Math.max(0, Math.min(1, values.energy));
  },

  /* 诊断快照：装机验收用 */
  snapshot: function () {
    var canvas = null;
    try {
      canvas = renderer && renderer.domElement ? renderer.domElement : null;
    } catch (error) {
      canvas = null;
    }
    return {
      playing: playing === true,
      currentIdx: currentIdx,
      queueLength: Array.isArray(playQueue) ? playQueue.length : -1,
      audioTime: audio && isFinite(audio.currentTime) ? audio.currentTime : null,
      audioReady: !!audio,
      analyser: !!analyser,
      lyricsLines: Array.isArray(lyricsLines) ? lyricsLines.length : -1,
      canvas: canvas ? { width: canvas.width, height: canvas.height, parent: canvas.parentNode ? canvas.parentNode.id : null } : null,
      bands: { bass: bass, mid: mid, treble: treble, energy: audioEnergy }
    };
  },

  /* 渲染统计（P1 用于量 draw call / 帧率） */
  renderInfo: function () {
    try {
      var info = renderer.info;
      return {
        calls: info.render.calls,
        triangles: info.render.triangles,
        geometries: info.memory.geometries,
        textures: info.memory.textures,
        programs: info.programs ? info.programs.length : null
      };
    } catch (error) {
      return null;
    }
  },

  /* 强制重排一次尺寸（宿主歌词页是 v-if 浮层，尺寸变化时移植层自己也会监听 resize） */
  resize: function (width, height) {
    try {
      renderer.setSize(width, height);
      if (typeof camera !== 'undefined' && camera && camera.isPerspectiveCamera) {
        camera.aspect = width / Math.max(1, height);
        camera.updateProjectionMatrix();
      }
    } catch (error) {
      MR.log('warn', 'state.resize failed: ' + (error && error.message ? error.message : error));
    }
  },

  /* 等价于原版 `10-shell/01-viewport-resize-shortcuts.js:2-11 refreshMainRendererViewport(reason)`：
     那个文件属于「外壳」，不在 62 文件移植集合里，但它只做三件事，照抄即可。 */
  refreshViewport: function (reason) {
    try {
      if (typeof camera !== 'undefined' && camera) {
        camera.aspect = Math.max(1, window.innerWidth) / Math.max(1, window.innerHeight);
        camera.updateProjectionMatrix();
      }
      if (typeof applyRendererPowerMode === 'function') applyRendererPowerMode();
      if (typeof requestStageLyricCameraSnap === 'function') requestStageLyricCameraSnap(4);
      MR.log('info', 'state.refreshViewport ' + (reason || 'sync'));
    } catch (error) {
      MR.log('warn', 'state.refreshViewport failed: ' + (error && error.message ? error.message : error));
    }
  },

  uniforms: function () {
    return typeof uniforms === 'undefined' ? null : uniforms;
  },

  /* 开发期深挖：相机/场景/材质计数（不认识的名字一律走 typeof 守卫） */
  debug: function () {
    var out = { camera: null, scene: null, uniformsKeys: null };
    try {
      if (typeof camera !== 'undefined' && camera && camera.position) {
        out.camera = {
          pos: [camera.position.x, camera.position.y, camera.position.z],
          fov: camera.fov,
          aspect: camera.aspect
        };
      }
    } catch (error) {
      out.camera = 'error: ' + (error && error.message);
    }
    try {
      if (typeof scene !== 'undefined' && scene && scene.children) {
        var sample = [];
        for (var i = 0; i < scene.children.length && sample.length < 24; i += 1) {
          var child = scene.children[i];
          sample.push({
            type: child.type,
            name: child.name || '',
            visible: child.visible !== false,
            count: child.geometry && child.geometry.attributes && child.geometry.attributes.position
              ? child.geometry.attributes.position.count
              : null
          });
        }
        out.scene = { children: scene.children.length, sample: sample };
      }
    } catch (error) {
      out.scene = 'error: ' + (error && error.message);
    }
    try {
      var u = typeof uniforms === 'undefined' ? null : uniforms;
      out.uniformsKeys = u ? Object.keys(u).slice(0, 40) : null;
      if (u) {
        out.alpha = u.uAlpha ? u.uAlpha.value : null;
        out.floatAlpha = u.uFloatAlpha ? u.uFloatAlpha.value : null;
        out.hasCover = u.uHasCover ? u.uHasCover.value : null;
        out.preset = u.uPreset ? u.uPreset.value : null;
        out.time = u.uTime ? u.uTime.value : null;
      }
    } catch (error) {
      out.uniformsKeys = 'error: ' + (error && error.message);
    }
    return out;
  }
};

/* ---------------- 原版调用序列的等价入口（不新增算法，只把被排除文件里的几行搬进来） ----------------
 *
 * 原版这两个动作发生在 `05-playback/13-playback-start-audio.js`（播放启动）与
 * `04-home-empty-wallpaper.js`（首页空态）里，那两个文件不在移植集合内，但它们调用的
 * `loadCoverFromUrl` / `coverUrlWithSize` / `tweenParticleAlpha` **都在**集合内
 * （`03-beat/05-cover-loading-crop.js`、`05-playback/01-cover-custom-map.js`、
 *  `02-visual/15-ripples-cover-depth.js:339`）。所以这里只做「照抄那几行调用」。
 */
MR.state.applySong = function (song) {
  if (!song || typeof song !== 'object') return false;
  /* 队列由 session 用宿主 MusicQueue 整条注入（P2），这里**不能**再把它截成单曲：
   * 只在队列里定位当前歌，找不到才退化成单曲队列。 */
  var index = -1;
  if (Array.isArray(playQueue)) {
    for (var i = 0; i < playQueue.length; i++) {
      if (playQueue[i] && playQueue[i].hash === song.hash) {
        index = i;
        break;
      }
    }
  }
  if (index >= 0) {
    currentIdx = index;
  } else {
    playQueue = [song];
    currentIdx = 0;
  }
  var opts = {
    deferHeavy: true,
    delay: 0,
    timeout: 1700,
    seamlessTrackSwitch: false,
    noCoverTransition: false
  };
  try {
    var url = '';
    if (typeof songCoverSrc === 'function') url = String(songCoverSrc(song, 400) || '');
    if (!url) url = String(song.cover || song.img || song.coverUrl || '');
    if (typeof loadCoverFromUrl === 'function') loadCoverFromUrl(url, opts);
    return true;
  } catch (error) {
    MR.log('warn', 'state.applySong: ' + (error && error.message ? error.message : error));
    return false;
  }
};

/* 粒子层整体透明度：照抄 13-playback-start-audio.js:1152（播放 1.0/220ms）与
 * 04-home-empty-wallpaper.js:77（空态 0.96/920ms）两处调用。 */
MR.state.setParticleVisible = function (visible) {
  try {
    if (typeof tweenParticleAlpha !== 'function' || typeof uniforms === 'undefined' || !uniforms.uAlpha) return false;
    var target = visible ? 1.0 : 0.96;
    var from = Number(uniforms.uAlpha.value) || 0;
    // 反复挂载/切歌会让多次 tween 叠加，uAlpha 可能累积到 1.5 以上（整屏发灰）。
    // 已经在目标附近就直接对齐，否则先补间、再在结束时兜底夹到目标值。
    if (Math.abs(from - target) <= 0.02) {
      uniforms.uAlpha.value = target;
      return true;
    }
    tweenParticleAlpha(from, target, visible ? 220 : 920);
    setTimeout(function () {
      try {
        var now = Number(uniforms.uAlpha.value) || 0;
        if (Math.abs(now - target) > 0.02 || now > 1.02) uniforms.uAlpha.value = target;
      } catch (error) {
        MR.log('warn', 'state.setParticleVisible.settle: ' + (error && error.message ? error.message : error));
      }
    }, visible ? 300 : 1000);
    return true;
  } catch (error) {
    MR.log('warn', 'state.setParticleVisible: ' + (error && error.message ? error.message : error));
    return false;
  }
};

/* 资源地址诊断：`MR.skullBinUrl` / `MR.tempoScriptUrl` 由 adapter 注入（adapter.ts:143-144）。
 * 骷髅预设（安魂 = preset 6）要 `02-visual/01-float-skull-backcover.js:223 loadSkullParticleAsset()`
 * 用 `fetch(MR.skullBinUrl)` 拉 1 MB 点云；节拍分析要音乐速度 worker 的脚本地址。
 * 两者失败时原版只 `console.warn`，不进诊断环，所以这里把状态摊出来给探针看。 */
MR.state.assets = function () {
  var out = { skullBinUrl: null, tempoScriptUrl: null, skullAsset: null, workshopBridgeUrl: null };
  try { out.skullBinUrl = MR.skullBinUrl || ''; } catch (error) { out.skullBinUrl = '<throw>'; }
  try { out.tempoScriptUrl = MR.tempoScriptUrl || ''; } catch (error) { out.tempoScriptUrl = '<throw>'; }
  try { out.workshopBridgeUrl = MR.workshopBridgeUrl || ''; } catch (error) { out.workshopBridgeUrl = '<throw>'; }
  try {
    if (typeof skullParticleAsset !== 'undefined' && skullParticleAsset) {
      out.skullAsset = {
        hasData: !!skullParticleAsset.data,
        failed: !!skullParticleAsset.failed,
        pending: !!skullParticleAsset.promise,
        points: skullParticleGroup ? skullParticleGroup.children.length : 0
      };
    }
  } catch (error) {
    out.skullAsset = { error: String((error && error.message) || error) };
  }
  return out;
};

/* 让骷髅资源可以重试：原版 load 失败会把 `failed` 钉死，之后永不重试。 */
MR.state.resetSkullAsset = function () {
  try {
    if (typeof skullParticleAsset === 'undefined' || !skullParticleAsset) return false;
    skullParticleAsset.failed = false;
    skullParticleAsset.promise = null;
    return true;
  } catch (error) {
    return false;
  }
};

/* 舞台层启动：照抄 `10-shell/05-startup-bindings.js:35,38-40` 的五行——
 * 原版在启动脚本里按 fx 开关建层，那个文件不在移植集合内，但被调用的函数都在。 */
MR.state.enableLyricsStage = function () {
  var report = { float: false, lyrics: false, backCover: false, starfield: false };
  try {
    if (typeof applyStartupStarfieldPreset === 'function') {
      applyStartupStarfieldPreset();
      report.starfield = true;
    }
    if (typeof fx !== 'undefined' && fx) {
      if (fx.floatLayer && typeof createFloatLayer === 'function') {
        createFloatLayer();
        report.float = true;
      }
      if (fx.particleLyrics && typeof createLyricsParticles === 'function') {
        createLyricsParticles();
        report.lyrics = true;
      }
      if (fx.backCover && typeof createBackCoverLayer === 'function') {
        createBackCoverLayer();
        report.backCover = true;
      }
      lyricsVisible = fx.particleLyrics === true;
    }
  } catch (error) {
    MR.log('error', 'state.enableLyricsStage: ' + (error && error.message ? error.message : error));
  }
  return report;
};

/* DIY 玩家模式常开（用户决定，m00255：「常开diy」）。
 * 原版这个开关是用户手动点的；面板的 peek 判定要求 diyPlayerMode 为真，
 * 所以这里调用原版的 applyDiyMode（`00-state/02-preferences-ui-modes.js:340`）。 */
MR.state.enableDiyMode = function () {
  try {
    if (typeof applyDiyMode === 'function') {
      applyDiyMode(true, { save: true });
      return diyPlayerMode === true;
    }
    return false;
  } catch (error) {
    MR.log('error', 'state.enableDiyMode: ' + (error && error.message ? error.message : error));
    return false;
  }
};

/* ============================================================
 * 视觉控制台的初始化（原版在启动绑定里调 bindFxPanel，那段外壳没移植）
 *
 *   `07-fx/07-bindings-shelf-immersive.js:1 bindFxPanel()` 是面板的总初始化：
 *   organizeFxPanel → buildPresetGrid（13 张预设卡）→ renderUserFxArchives →
 *   buildLyricColorControls（18 色网格）→ 给所有 slider/toggle 挂监听。
 *   它唯一的调用者在我们没有移植的启动绑定模块里（和 applyStartupStarfieldPreset 同款），
 *   不调它的话：视觉预设区是空的、面板滑条拖了没反应、开关点了不生效。
 * ============================================================ */
MR.state.enableFxPanel = function () {
  var report = { bound: false, presets: 0, colorRows: 0, ranges: 0, toggles: 0, error: null, registered: 0 };
  /* 控制台重组会「先建新容器 → 搬节点 → 删旧容器」，搬移中途节点不在文档里；
   * 先把面板里所有带 id 的真节点登记进 document 外观的登记表，
   * 否则原版会拿到游离替身并把真控件丢掉（`#fx-overlay-fold` 那 13 个开关就是这么没的）。 */
  try {
    if (typeof __mrRegisterNodes === 'function') {
      report.registered = __mrRegisterNodes(document.getElementById('fx-panel'));
    }
  } catch (error) {
    report.error = String((error && error.message) || error);
  }
  try {
    if (typeof bindFxPanel === 'function') {
      bindFxPanel();
      report.bound = true;
    }
  } catch (error) {
    report.error = String((error && error.message) || error);
    MR.log('error', 'state.enableFxPanel: ' + report.error, error);
  }
  try {
    var grid = document.getElementById('preset-grid');
    report.presets = grid ? grid.children.length : 0;
    report.colorRows = document.querySelectorAll('#fx-panel .lyric-color-row').length;
    report.ranges = document.querySelectorAll('#fx-panel input[type=range]').length;
    report.toggles = document.querySelectorAll('#fx-panel .fx-toggle').length;
    report.tabs = document.querySelectorAll('#fx-panel .fx-tab').length;
  } catch (error) {
    /* 统计失败不影响功能 */
  }
  try {
    report.fontUpload = MR.state.enableFontUpload();
  } catch (error) {
    report.fontUpload = { bound: false, error: String((error && error.message) || error) };
  }
  /* 面板组好之后再把「调了也没用」的控件藏起来 —— 必须晚于 organizeFxConsoleWorkspace()，
   * 因为分页/分组容器是那时候才建出来的。 */
  try {
    report.inert = MR.state.hideInertControls();
  } catch (error) {
    report.inert = { error: String((error && error.message) || error) };
  }
  MR.log('info', 'state.enableFxPanel ' + JSON.stringify(report));
  return report;
};

/* ============================================================
 * 「没实现的控件」隐藏（不是删除 —— DOM 全部保留）
 *
 * 用户要求：插件里那些调了也没有用（没实现）的东西要隐藏掉，但不能删，
 * 以后可能会实现。所以只打 `data-mr-inert="1"` 标记，隐藏规则在 overlay.css。
 *
 * 两类来源：
 *   1) 结构性排除项（docs/06 §6、docs/18 §2 已定的不移植子系统）
 *        shelf  整页：3D 歌单架 27 项 + 摄像头交互
 *        desktop     桌面歌词 8 项（syncDesktopOverlayState 是空实现）
 *        glass       玻璃与左栏 7 项（调的是 Mineradio 自己的窗口/歌单栏）
 *        startup     启动与退出（关闭窗口行为、恢复播放：桌面语义）
 *        output      播放输出（音频输出设备：宿主不暴露）
 *        memory      内存管理（压缩/释放阈值：桌面语义）
 *   2) 死链控件：内联 `onclick="name(...)"` 的 name 在 `__MR_HANDLERS` 里不存在，
 *      说明原版函数没进 62 文件集合（只有 stubs 的空实现），点了必然无反应。
 * ============================================================ */
MR.state.hideInertControls = function (options) {
  var opts = options || {};
  var report = { marks: 0, tabs: [], groups: [], dead: 0, deadNames: [] };
  var panel = document.getElementById('fx-panel');
  if (!panel) {
    report.reason = 'no-panel';
    return report;
  }
  var HIDDEN_TABS = opts.tabs || ['shelf'];
  var HIDDEN_GROUPS = opts.groups || ['desktop', 'glass', 'startup', 'output', 'memory'];

  function mark(node, why) {
    if (!node || node.getAttribute('data-mr-inert') === '1') return false;
    node.setAttribute('data-mr-inert', '1');
    node.setAttribute('data-mr-inert-why', why);
    report.marks++;
    return true;
  }

  var i;
  var j;
  for (i = 0; i < HIDDEN_TABS.length; i++) {
    var tabKey = HIDDEN_TABS[i];
    var tabBtn = panel.querySelector('[data-fx-tab="' + tabKey + '"]');
    var page = panel.querySelector('[data-fx-page="' + tabKey + '"]');
    if (tabBtn) {
      mark(tabBtn, 'tab:' + tabKey);
      report.tabs.push(tabKey);
    }
    if (page) mark(page, 'tab:' + tabKey);
  }

  for (i = 0; i < HIDDEN_GROUPS.length; i++) {
    var groupKey = HIDDEN_GROUPS[i];
    var groups = panel.querySelectorAll('[data-fx-console-group="' + groupKey + '"]');
    if (groups.length > 0) report.groups.push(groupKey);
    for (j = 0; j < groups.length; j++) mark(groups[j], 'group:' + groupKey);
  }

  /* 死链：内联处理器名字查不到 → 隐藏它所属的控件行（不连带整组） */
  var ATTRS = ['onclick', 'oninput', 'onchange', 'onmousemove', 'onmouseleave'];
  var NAME_RE = /^\s*([A-Za-z_$][\w$]*)\s*\(/;
  var deadNames = {};
  var nodes = panel.querySelectorAll('[onclick], [oninput], [onchange], [onmousemove], [onmouseleave]');
  for (i = 0; i < nodes.length; i++) {
    var node = nodes[i];
    var name = '';
    for (j = 0; j < ATTRS.length; j++) {
      var raw = node.getAttribute(ATTRS[j]);
      if (!raw) continue;
      var m = NAME_RE.exec(raw);
      if (m) {
        name = m[1];
        break;
      }
    }
    if (name === '') continue;
    if (typeof __mrHandlerTable[name] === 'function') continue;
    deadNames[name] = true;
    report.dead++;
    var host = node.closest('.fx-slider, .fx-toggle, .lyric-color-row, .fx-seg') || node;
    mark(host, 'dead:' + name);
  }
  report.deadNames = Object.keys(deadNames);
  MR.log(
    'info',
    'state.hideInertControls marks=' + report.marks +
      ' tabs=' + JSON.stringify(report.tabs) +
      ' groups=' + JSON.stringify(report.groups) +
      ' dead=' + report.dead
  );
  return report;
};

/* ============================================================
 * D11 · 上传字体：把隐藏的 #lyric-font-input 接到原版处理函数
 *
 * 原版绑定在 `07-fx/05-upload-dragdrop.js:328-329`（未移植的外壳模块）：
 *   lyricFontInput.addEventListener('change', e => {
 *     handleLyricFontFiles(e.target.files);
 *     e.target.value = '';
 *   });
 * 处理函数本身在已移植的 `07-fx/03-cover-picker-fonts.js:174 handleLyricFontFiles()`，
 * 它做 校验 → FileReader 读 dataURL → `registerCustomLyricFont()`（FontFace 注册 + localStorage 存档）
 * → `updateLyricFontControls()` → `setLyricFont(key)`。
 * ============================================================ */
MR.state.enableFontUpload = function () {
  var report = { bound: false, input: false, error: null };
  try {
    var input = document.getElementById('lyric-font-input');
    report.input = !!(input && input.tagName === 'INPUT');
    if (!report.input) return report;
    if (input.__mrFontBound === true) {
      report.bound = true;
      return report;
    }
    input.addEventListener('change', function (event) {
      try {
        if (typeof handleLyricFontFiles === 'function') handleLyricFontFiles(event.target.files);
      } catch (error) {
        MR.log('error', 'state.fontUpload: ' + String((error && error.message) || error), error);
      }
      try {
        event.target.value = '';
      } catch (error) {
        /* 忽略 */
      }
    });
    input.__mrFontBound = true;
    report.bound = true;
  } catch (error) {
    report.error = String((error && error.message) || error);
    MR.log('error', 'state.enableFontUpload: ' + report.error, error);
  }
  return report;
};

/* ============================================================
 * P3 音频桥：把宿主真正的 `<audio>` 交给移植层
 *
 * 背景（docs/research/D-port-manifest.md §5 阻塞 B1）：
 *   原版的 `audio` 是它自己 `new Audio()` 的播放器；我们这边宿主把播放器建在内存里，
 *   但**主世界内容脚本与宿主同处一个 JS realm**，所以我们能用探针拿到那个元素本身，
 *   然后调用**原版自己的** `initAudio()`（05-playback/08-audio-graph-controls.js:107）建图：
 *   createMediaElementSource(audio) → analyser(fft 2048, smoothing .58) + beatAnalyser(fft 1024, .10)
 *   → analyser → gainNode → destination。
 *   图建好以后 `11-main-loop.js:362` 那段就会自己算 bass/mid/treble/energy/beatPulse，
 *   于是辉光呼吸、电影镜头、涟漪、歌词阳光全部按原版逻辑活过来 —— 我们一个新算法都没写。
 * ============================================================ */
MR.state.bindRealAudio = function (element) {
  var out = { ok: false, bound: false, graph: null, ctx: null, analyserFft: null };
  try {
    if (!element) {
      out.reason = 'no-element';
      return out;
    }
    /* 移植层内部所有 `audio.currentTime` / `audio.paused` / `audio.src` 从此读真值 */
    audio = element;
    out.bound = true;
    out.src = String(element.src || '').slice(0, 80);
    if (typeof audioReady !== 'undefined') audioReady = true;
    if (typeof initAudio === 'function') out.graph = initAudio();
    try {
      if (typeof audioCtx !== 'undefined' && audioCtx && audioCtx.state === 'suspended' && audioCtx.resume) {
        audioCtx.resume().then(
          function () {
            MR.log('info', 'audio: AudioContext resumed');
          },
          function () {
            /* 忽略 */
          }
        );
      }
    } catch (error) {
      /* 忽略 */
    }
    try {
      out.ctx = typeof audioCtx !== 'undefined' && audioCtx ? audioCtx.state : null;
      out.analyserFft = typeof analyser !== 'undefined' && analyser ? analyser.fftSize : null;
    } catch (error) {
      /* 忽略 */
    }
    out.ok = out.graph === true || out.analyserFft !== null;
  } catch (error) {
    out.error = String((error && error.message) || error);
    MR.log('error', 'state.bindRealAudio: ' + out.error);
  }
  return out;
};

MR.state.audioGraph = function () {
  var out = { bands: null };
  try {
    out.hasAudio = typeof audio !== 'undefined' && !!audio;
    out.src = audio ? String(audio.src || '').slice(0, 60) : '';
    out.paused = audio ? audio.paused === true : null;
    out.currentTime = audio ? Math.round(audio.currentTime * 1000) / 1000 : null;
    out.readyState = audio ? audio.readyState : null;
    out.audioReady = typeof audioReady !== 'undefined' ? audioReady === true : null;
    out.ctx = typeof audioCtx !== 'undefined' && audioCtx ? audioCtx.state : null;
    out.sampleRate = typeof audioCtx !== 'undefined' && audioCtx ? audioCtx.sampleRate : null;
    out.analyserFft = typeof analyser !== 'undefined' && analyser ? analyser.fftSize : null;
    out.beatFft = typeof beatAnalyser !== 'undefined' && beatAnalyser ? beatAnalyser.fftSize : null;
    out.gain = typeof gainNode !== 'undefined' && gainNode ? Math.round(gainNode.gain.value * 1000) / 1000 : null;
    out.sourceKind = typeof source === 'undefined' || !source ? null : (source.__mineradioUsesCapture ? 'capture' : 'media-element');
    out.graphHealthy = typeof audioGraphHealthy === 'function' ? audioGraphHealthy() === true : null;
  } catch (error) {
    /* 忽略 */
  }
  try {
    if (typeof frequencyData !== 'undefined' && frequencyData && analyser) {
      analyser.getByteFrequencyData(frequencyData);
      var sum = 0;
      var peak = 0;
      for (var i = 0; i < frequencyData.length; i += 1) {
        sum += frequencyData[i];
        if (frequencyData[i] > peak) peak = frequencyData[i];
      }
      out.freq = { bins: frequencyData.length, sum: sum, peak: peak };
    }
  } catch (error) {
    out.freq = 'err';
  }
  try {
    out.bands = {
      bass: Math.round(smoothBass * 1000) / 1000,
      mid: Math.round(smoothMid * 1000) / 1000,
      treble: Math.round(smoothTreb * 1000) / 1000,
      energy: Math.round(smoothEnergy * 1000) / 1000,
      beatPulse: Math.round(beatPulse * 1000) / 1000
    };
  } catch (error) {
    out.bands = 'err';
  }
  try {
    out.realtimeBeat = typeof realtimeBeat !== 'undefined' && realtimeBeat
      ? {
          low: Math.round((realtimeBeat.low || 0) * 1000) / 1000,
          confidence: Math.round((realtimeBeat.confidence || 0) * 1000) / 1000,
          strength: Math.round((realtimeBeat.strength || 0) * 1000) / 1000
        }
      : null;
  } catch (error) {
    out.realtimeBeat = 'err';
  }
  return out;
};

/* 开发/验收入口：mainEval 里直接 window.__moelyricsPort.inspect()。
 * 移植层的一切都在 bundle 的 IIFE 闭包里，页面作用域看不到 lyricsVisible / stageLyrics / fx，
 * 所以验收所需的内部状态必须在这里一次性导出。 */
MR.state.inspect = function () {
  var out = { lyricsVisible: null, lines: null, stage: null, fx: null, uniforms: null, render: null };
  try {
    out.lyricsVisible = lyricsVisible === true;
  } catch (error) {
    out.lyricsVisible = 'undef';
  }
  try {
    out.lines = lyricsLines ? lyricsLines.length : null;
  } catch (error) {
    out.lines = 'undef';
  }
  try {
    if (typeof audio !== 'undefined' && audio) {
      out.audio = {
        src: String(audio.src || ''),
        paused: audio.paused === true,
        ended: audio.ended === true,
        currentTime: audio.currentTime,
        duration: audio.duration
      };
    }
    out.playing = typeof playing === 'undefined' ? null : playing === true;
  } catch (error) {
    out.audio = 'err';
  }
  try {
    if (typeof stageLyrics !== 'undefined' && stageLyrics && stageLyrics.group) {
      var g = stageLyrics.group;
      out.stage = {
        children: g.children.length,
        visible: g.visible !== false,
        scale: [g.scale.x, g.scale.y, g.scale.z],
        pos: [g.position.x, g.position.y, g.position.z],
        keys: Object.keys(stageLyrics).slice(0, 30)
      };
    }
  } catch (error) {
    out.stage = 'err';
  }
  try {
    if (typeof fx !== 'undefined' && fx) {
      out.fx = {
        preset: fx.preset,
        lyricsMode: fx.lyricsMode,
        lyricMulti: fx.lyricMulti,
        lyricPauseHold: fx.lyricPauseHold,
        lyricCameraLock: fx.lyricCameraLock,
        lyricScale: fx.lyricScale,
        lyricOffsetX: fx.lyricOffsetX,
        lyricOffsetY: fx.lyricOffsetY,
        lyricStyle: fx.lyricMotionStyle,
        lyricGlow: fx.lyricGlow,
        lyricGlowBeat: fx.lyricGlowBeat,
        lyricGlowParticles: fx.lyricGlowParticles,
        lyricVerticalFloat: fx.lyricVerticalFloat,
        lyricTranslationMode: fx.lyricTranslationMode,
        particleLyrics: fx.particleLyrics,
        floatLayer: fx.floatLayer,
        bloom: fx.bloom,
        edge: fx.edge,
        backgroundStarRiver: fx.backgroundStarRiver
      };
    }
  } catch (error) {
    out.fx = 'err';
  }
  try {
    if (typeof uniforms !== 'undefined' && uniforms) {
      out.uniforms = {
        uAlpha: uniforms.uAlpha ? uniforms.uAlpha.value : null,
        uHasCover: uniforms.uHasCover ? uniforms.uHasCover.value : null,
        uPreset: uniforms.uPreset ? uniforms.uPreset.value : null,
        uTime: uniforms.uTime ? uniforms.uTime.value : null
      };
    }
  } catch (error) {
    out.uniforms = 'err';
  }
  try {
    if (typeof renderer !== 'undefined' && renderer && renderer.info) {
      var info = renderer.info;
      out.render = {
        calls: info.render.calls,
        triangles: info.render.triangles,
        geometries: info.memory.geometries,
        textures: info.memory.textures,
        programs: info.programs ? info.programs.length : null,
        pixelRatio: renderer.getPixelRatio()
      };
    }
  } catch (error) {
    out.render = 'err';
  }
  return out;
};

/* 场景审计：逐层列出 object 的 type/visible/renderOrder/顶点数/关键 uniform。
 * 用途：P1「52 条可见元素」逐条核对（描边层、辉光层、星尘 132 点、阳光 uSolar、
 * sweep/shimmer/glitch 的 uniform 取值），以及排查「某层到底有没有建出来」。 */
MR.state.sceneAudit = function (maxDepth) {
  var depth = typeof maxDepth === 'number' ? maxDepth : 3;
  var UF = ['uSolar', 'uSweep', 'uShimmer', 'uGlitch', 'uGlitchBurst', 'uEdgeBoost', 'uProgress', 'uActiveMix', 'uOpacity'];
  function uniformsOf(mat) {
    if (!mat || !mat.uniforms) return null;
    var out = {};
    for (var i = 0; i < UF.length; i++) {
      if (mat.uniforms[UF[i]]) out[UF[i]] = mat.uniforms[UF[i]].value;
    }
    return out;
  }
  function describe(o, path) {
    var pos = o.geometry && o.geometry.attributes && o.geometry.attributes.position;
    return {
      path: path,
      type: o.type,
      name: o.name || '',
      visible: o.visible !== false,
      renderOrder: o.renderOrder,
      count: pos ? pos.count : null,
      material: o.material ? (o.material.type || '') : null,
      uniforms: uniformsOf(o.material)
    };
  }
  function walk(root, path, level, acc) {
    if (!root || !root.children) return acc;
    for (var i = 0; i < root.children.length; i++) {
      var child = root.children[i];
      var p = path + '/' + i + (child.name ? ':' + child.name : '');
      acc.push(describe(child, p));
      if (level < depth) walk(child, p, level + 1, acc);
    }
    return acc;
  }
  var out = { scene: [], stage: [] };
  try {
    out.scene = walk(typeof scene !== 'undefined' ? scene : null, 'scene', 0, []).slice(0, 200);
  } catch (error) {
    out.scene = 'err:' + (error && error.message);
  }
  try {
    if (typeof stageLyrics !== 'undefined' && stageLyrics && stageLyrics.group) {
      out.stage = walk(stageLyrics.group, 'stage', 0, []).slice(0, 200);
    }
  } catch (error) {
    out.stage = 'err:' + (error && error.message);
  }
  return out;
};

/* 歌词行诊断：译文行为什么不出图，只能看移植层内部（行对象 / 译文条目 / 驻留行表）。
 * 这些函数都在 02-visual/14-stage-lyrics-rendering.js 里，同属本 IIFE 作用域。 */
MR.state.lyricDebug = function () {
  var out = { mode: null, index: null, base: null, translationEntry: null, rows: [], required: [] };
  try {
    out.mode = typeof normalizeLyricTranslationMode === 'function'
      ? normalizeLyricTranslationMode(fx && fx.lyricTranslationMode)
      : (fx && fx.lyricTranslationMode);
  } catch (error) {
    out.mode = 'err:' + (error && error.message);
  }
  try {
    out.index = stageLyrics && stageLyrics.currentIdx;
    var idx = Math.round(Number(out.index));
    if (isFinite(idx) && idx >= 0) {
      var entry = stageLyricTrackBaseEntry(idx);
      out.base = entry ? { text: entry.text, translation: entry.translation } : null;
      var tr = entry ? makeStageLyricTranslationEntry(entry, true) : null;
      out.translationEntry = tr ? { text: tr.text, role: tr.role, alpha: tr.alpha, scale: tr.scale } : null;
      var line = lyricsLines && lyricsLines[idx];
      out.rawLine = line ? { translation: line.translation, translationSource: line.translationSource } : null;
    }
  } catch (error) {
    out.base = 'err:' + (error && error.message);
  }
  try {
    var mesh = stageLyrics && stageLyrics.current;
    var data = mesh && mesh.userData && mesh.userData.lyric;
    if (data && Array.isArray(data.rowLayers)) {
      out.rows = data.rowLayers.slice(0, 24).map(function (row) {
        return {
          key: typeof stageLyricResidentRowKey === 'function' ? stageLyricResidentRowKey(row) : '?',
          uploaded: row.renderLineUploaded === true,
          hasReadability: !!row.readability,
          hasGlow: !!row.glow
        };
      });
    }
  } catch (error) {
    out.rows = 'err:' + (error && error.message);
  }
  try {
    var mesh2 = stageLyrics && stageLyrics.current;
    var data2 = mesh2 && mesh2.userData && mesh2.userData.lyric;
    if (data2) {
      var idx2 = Math.max(0, Math.round(Number(stageLyrics.currentIdx) || 0));
      var offsets = typeof lyricDisplayOffsetsForMode === 'function'
        ? lyricDisplayOffsetsForMode(data2.displayMode || (fx && fx.lyricDisplayMode))
        : [0];
      offsets.forEach(function (off) {
        var li = idx2 + Math.round(Number(off) || 0);
        var e = stageLyricTrackBaseEntry(li);
        if (!e) return;
        out.required.push({ line: li, primary: true, translation: !!(e.translation && e.translation.length) });
      });
    }
  } catch (error) {
    out.required = 'err:' + (error && error.message);
  }
  return out;
};

/* ============================================================
 *  内联事件处理器 → 事件委托
 *
 *  fx-panel.html 原文里是 `onclick="toggleFx('bloom')"` 这种内联属性（122 个）
 *  + 4 个 oninput + mousemove/mouseleave 各 1 个。内联事件处理器受宿主页面
 *  CSP 的 `script-src` 约束，而宿主没有 'unsafe-inline' —— 属性里的代码
 *  一行都不会执行，面板上所有开关/按钮/折叠标题因此全是死的。
 *
 *  修法（等价于 docs/research/A-fx-panel.md 提的「改事件委托」）：
 *  在 overlay 根节点上用捕获阶段监听一次 click/input/mousemove/mouseleave，
 *  命中最近的 `[onclick]`（或对应属性）后，把属性字符串解析成
 *  「函数名 + 字面量实参」，从构建期生成的 __MR_HANDLERS 表里取同名函数调用。
 *  全程不用 eval / new Function（CSP 也不允许），也不改 HTML 原文。
 *
 *  函数表由 scripts/build-mineradio.mjs 扫描四个 HTML 片段生成，
 *  名字都是 62 个模块（或 stubs）在同一作用域里的顶层声明。
 * ============================================================ */
var __mrHandlerTable = (typeof __MR_HANDLERS === 'object' && __MR_HANDLERS) || {};

function __mrParseArgToken(token, el, ev) {
  var tok = String(token == null ? '' : token).trim();
  if (tok === '') return null;
  if (tok === 'this.value') return el.value;
  if (tok === 'this.checked') return el.checked;
  if (tok === 'this.selectedIndex') return el.selectedIndex;
  if (tok === 'this') return el;
  if (tok === 'event') return ev;
  if (tok === 'true') return true;
  if (tok === 'false') return false;
  if (tok === 'null') return null;
  if (/^-?\d+(?:\.\d+)?$/.test(tok)) return Number(tok);
  if (/^'(.*)'$/.test(tok)) return tok.slice(1, -1);
  if (/^"(.*)"$/.test(tok)) return tok.slice(1, -1);
  return null;
}

/* 顶层逗号切分，尊重引号内的逗号 */
function __mrSplitArgs(src) {
  var out = [];
  var depth = 0;
  var quote = null;
  var cur = '';
  for (var i = 0; i < src.length; i++) {
    var ch = src.charAt(i);
    if (quote) {
      cur += ch;
      if (ch === quote && src.charAt(i - 1) !== '\\') quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{') depth++;
    if (ch === ')' || ch === ']' || ch === '}') depth--;
    if (ch === ',' && depth === 0) {
      out.push(cur);
      cur = '';
      continue;
    }
    cur += ch;
  }
  if (cur.trim() !== '') out.push(cur);
  return out;
}

var __mrInlineCache = {};
var __mrInlineMisses = {};
var __mrInlineRuns = 0;

/* 执行一段内联属性值；返回 true 表示已处理 */
function __mrRunInline(raw, el, ev) {
  var src = String(raw == null ? '' : raw).trim();
  if (src === '') return false;
  var cached = __mrInlineCache[src];
  if (cached === false) return false;
  var task = cached;
  var m;
  if (!task) {
    /* 只有 5 个非「name(args)」形态：折叠标题的 classList.toggle 与一个 .click() */
    if ((m = /^document\.getElementById\('([^']+)'\)\.classList\.toggle\('([^']+)'\)$/.exec(src))) {
      task = { kind: 'toggle-class', id: m[1], cls: m[2] };
    } else if ((m = /^document\.getElementById\('([^']+)'\)\.click\(\)$/.exec(src))) {
      task = { kind: 'click-el', id: m[1] };
    } else if ((m = /^([A-Za-z_$][\w$]*)\s*\(([^]*)\)\s*;?$/.exec(src))) {
      task = { kind: 'call', name: m[1], argSrc: m[2] };
    } else {
      __mrInlineCache[src] = false;
      __mrInlineMisses[src] = 'unparsed';
      return false;
    }
    __mrInlineCache[src] = task;
  }
  try {
    if (task.kind === 'toggle-class') {
      var target = document.getElementById(task.id);
      if (target && target.classList) target.classList.toggle(task.cls);
      __mrInlineRuns++;
      return true;
    }
    if (task.kind === 'click-el') {
      var btn = document.getElementById(task.id);
      if (btn && typeof btn.click === 'function') btn.click();
      __mrInlineRuns++;
      return true;
    }
    var fn = __mrHandlerTable[task.name];
    if (typeof fn !== 'function') {
      __mrInlineMisses[task.name] = String(fn);
      return false;
    }
    var rawArgs = __mrSplitArgs(task.argSrc);
    var args = [];
    for (var i = 0; i < rawArgs.length; i++) args.push(__mrParseArgToken(rawArgs[i], el, ev));
    fn.apply(el, args);
    __mrInlineRuns++;
    return true;
  } catch (error) {
    MR.log('error', 'inline-handler: ' + src, error);
    return false;
  }
}

/* 在 overlay 根上装一次捕获监听，面板 DOM 被 organizeFxConsoleWorkspace 重建也不受影响 */
MR.state.wireInlineHandlers = function () {
  var stats = { root: false, click: 0, input: 0, pointer: 0, runs: 0, missing: null };
  var root = null;
  try {
    root = document.getElementById('moelyrics-overlay');
  } catch (error) {
    root = null;
  }
  if (!root) return stats;
  stats.root = true;
  if (root.__mrInlineWired !== true) {
    root.__mrInlineWired = true;
    var bind = function (type, attr) {
      root.addEventListener(
        type,
        function (ev) {
          var node = ev.target;
          while (node && node !== root) {
            if (node.getAttribute && node.getAttribute(attr) !== null) {
              if (__mrRunInline(node.getAttribute(attr), node, ev)) {
                /* 命中我们自己处理的元素：不要再冒泡给页面，避免二次触发 */
                ev.stopPropagation();
              }
              return;
            }
            node = node.parentNode;
          }
        },
        true
      );
    };
    bind('click', 'onclick');
    bind('input', 'oninput');
    bind('mousemove', 'onmousemove');
    bind('mouseleave', 'onmouseleave');
    bind('change', 'onchange');
  }
  stats.click = root.querySelectorAll('[onclick]').length;
  stats.input = root.querySelectorAll('[oninput]').length;
  stats.pointer = root.querySelectorAll('[onmousemove],[onmouseleave],[onchange]').length;
  stats.runs = __mrInlineRuns;
  var missing = [];
  for (var key in __mrInlineMisses) {
    if (Object.prototype.hasOwnProperty.call(__mrInlineMisses, key)) {
      missing.push(key + '=' + __mrInlineMisses[key]);
    }
  }
  stats.missing = missing.length ? missing : null;
  stats.handlerTable = Object.keys(__mrHandlerTable).length;
  return stats;
};

/* ============================================================
 *  整曲离线节拍分析（P3）
 *  原版由未移植的播放链调用 scheduleBeatAnalysis(songId, audioUrl, token, song)，
 *  这里按同一签名补一个入口：只做「换 token + 调原版函数」，不重写算法。
 *  出处：vendor/mineradio/modules/03-beat/00-tempo-worker-cache-prefetch.js:195
 * ============================================================ */

/* 队列快照（P2 数据层：宿主 MusicQueue → 移植层 playQueue 的桥接结果） */
MR.state.queueInfo = function () {
  try {
    var pick = function (song) {
      if (!song) return null;
      return {
        hash: song.hash || '',
        name: song.name || '',
        artist: song.artist || '',
        duration: typeof song.duration === 'number' ? Math.round(song.duration * 10) / 10 : null,
        hasCover: !!(song.cover || song.img)
      };
    };
    return {
      length: playQueue ? playQueue.length : 0,
      index: currentIdx,
      current: pick(playQueue && playQueue[currentIdx]),
      next: pick(playQueue && playQueue[currentIdx + 1]),
      hash: typeof beatMapSongKey === 'function' && playQueue && playQueue[currentIdx] ? beatMapSongKey(playQueue[currentIdx]) : ''
    };
  } catch (error) {
    return { error: String((error && error.message) || error) };
  }
};

MR.state.startBeatAnalysis = function () {
  try {
    if (typeof scheduleBeatAnalysis !== 'function') {
      return { ok: false, reason: 'scheduleBeatAnalysis 不可用' };
    }
    var song = playQueue && playQueue[currentIdx] ? playQueue[currentIdx] : null;
    var url = audio && audio.src ? audio.src : '';
    if (!song || !url) return { ok: false, reason: '没有可分析的歌曲' };
    var key = typeof beatMapSongKey === 'function' ? beatMapSongKey(song) : '';
    if (!key) return { ok: false, reason: 'beatMapSongKey 为空' };
    if (beatMapCache && beatMapCache[key]) {
      return { ok: true, cached: true, key: key, visualBeats: beatMapCache[key].visualBeatCount || 0 };
    }
    beatMapToken++;
    scheduleBeatAnalysis(key, url, beatMapToken, song);
    return {
      ok: true,
      cached: false,
      key: key,
      token: beatMapToken,
      busy: !!beatMapBusy,
      delayMs: beatAnalysisConfig ? beatAnalysisConfig.delayMs : null,
      url: String(url).slice(0, 96)
    };
  } catch (error) {
    MR.log('error', 'state.startBeatAnalysis', error && error.message ? error.message : error);
    return { ok: false, reason: String((error && error.message) || error) };
  }
};

MR.state.beatStatus = function () {
  try {
    var song = playQueue && playQueue[currentIdx] ? playQueue[currentIdx] : null;
    var key = song && typeof beatMapSongKey === 'function' ? beatMapSongKey(song) : '';
    var map = key && beatMapCache ? beatMapCache[key] : null;
    return {
      key: key,
      cached: !!map,
      current: !!currentBeatMap,
      token: beatMapToken,
      busy: !!beatMapBusy,
      startedAt: typeof beatAnalysisStartedAt === 'number' ? beatAnalysisStartedAt : 0,
      visualBeats: map ? map.visualBeatCount || 0 : 0,
      kicks: map && map.kicks ? map.kicks.length : 0,
      cameraBeats: map && map.cameraBeats ? map.cameraBeats.length : 0,
      pulseBeats: map && map.pulseBeats ? map.pulseBeats.length : 0,
      gridStep: map ? map.gridStep || 0 : 0,
      bpm: map ? map.bpm || 0 : 0,
      tempoSource: map ? map.tempoSource || '' : '',
      cursor: typeof beatCam === 'object' && beatCam ? beatCam.nextIdx : null,
      punch: typeof beatCam === 'object' && beatCam ? Math.round(beatCam.punch * 1000) / 1000 : null,
      lastTriggerAt: typeof beatCam === 'object' && beatCam ? beatCam.lastTriggerAt : null,
      lastRealtimeAt: typeof beatCam === 'object' && beatCam ? beatCam.lastRealtimeAt : null,
      events: typeof beatCam === 'object' && beatCam && beatCam.events ? beatCam.events.length : null,
      gridLocked: !!(typeof rtBeat === 'object' && rtBeat && rtBeat.lastHitAt > 0)
    };
  } catch (error) {
    return { error: String((error && error.message) || error) };
  }
};

/* 移交给移植层：launch 之后由 session 调用（面板可能晚于 bundle 执行被搬节点） */
try {
  MR.state.inlineHandlerReport = MR.state.wireInlineHandlers;
} catch (error) {
  /* 忽略 */
}

/* ============================================================
 *  内联事件处理器的函数表（构建期由 scripts/build-mineradio.mjs 生成）
 *  未命中时是 null —— 调用方会把它记进 missing 列表，不静默失败。
 * ============================================================ */

try {
  window.__moelyricsPort = MR.state;
} catch (error) {
  /* 忽略 */
}

/* 面板/浮层 HTML 在 bundle 执行前已经挂好（overlay.attach 先于 ensure），
 * 这里立刻装一次内联事件委托；之后即使移植层重建面板节点，委托也仍然有效
 * （监听器装在 overlay 根上，不装在具体控件上）。 */
try {
  MR.state.inlineHandlerStats = MR.state.wireInlineHandlers();
  MR.log('info', 'inline-handler ' + JSON.stringify(MR.state.inlineHandlerStats));
} catch (error) {
  MR.log('warn', 'inline-handler 安装失败', error);
}
