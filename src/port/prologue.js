/* Mineradio 移植层前言 —— 我们自己的代码（GPL-3.0-only），不是 Mineradio 原文。
 *
 * 这段代码被 scripts/build-mineradio.mjs 插在 62 个模块之前、同一个函数作用域里，
 * 因此这里的每个声明对所有模块可见，又不会泄漏到宿主 window。
 *
 * 它只做三件事：
 *   1. 把移植层需要的全局名接到适配层 MR 上（真正的宿主数据由 src/port/adapter.ts 提供）；
 *   2. 用 rAF 闸门控制「歌词页开着才渲染」，因为移植层是常驻循环，原版从不需要暂停；
 *   3. 兜住未定义标识符的 stub（清单来自 scripts/probe-missing.mjs，不靠猜）。
 */

/* ---------- 1. rAF 闸门 ---------- */
var __MR_RAF_ACTIVE__ = false;
var __MR_RAF_SEQ__ = 0;
var __MR_RAF_QUEUED__ = new Map();

function requestAnimationFrame(callback) {
  if (__MR_RAF_ACTIVE__) return window.requestAnimationFrame(callback);
  var id = ++__MR_RAF_SEQ__;
  __MR_RAF_QUEUED__.set(id, callback);
  return id;
}

function cancelAnimationFrame(id) {
  if (__MR_RAF_QUEUED__.delete(id)) return;
  window.cancelAnimationFrame(id);
}

function __mrSetActive(active) {
  if (active === __MR_RAF_ACTIVE__) return;
  __MR_RAF_ACTIVE__ = active;
  if (!active) return;
  var pending = __MR_RAF_QUEUED__;
  __MR_RAF_QUEUED__ = new Map();
  pending.forEach(function (callback) {
    try {
      window.requestAnimationFrame(callback);
    } catch (error) {
      MR.log('error', 'raf flush', error);
    }
  });
}

/* ---------- 2. 适配层入口 ---------- */
/** music-tempo 库由构建期内置（原版是运行时 fetch + eval，见补丁 tempo-eval-fallback）。 */
MR.musicTempo = function () {
  return typeof MusicTempoBundle === 'object' && MusicTempoBundle ? MusicTempoBundle : null;
};

MR.runtime = {
  setActive: __mrSetActive,
  isActive: function () {
    return __MR_RAF_ACTIVE__;
  }
};

/** 统一错误出口：移植层任何异常都进适配层环形日志，绝不冒泡成未捕获异常。 */
function __mrGuard(label, fn, fallback) {
  try {
    return fn();
  } catch (error) {
    MR.log('error', label, error);
    return fallback;
  }
}

/* ---------- 3. document 兜底（宿主没有 Mineradio 的应用界面） ----------
 *
 * 移植层的 62 个模块是「整个应用」的脚本，其中一批文件在**顶层**就给自家界面元素挂事件，
 * 例如 `07-search.js` 末尾直接 `$input.addEventListener('input', ...)`：
 * 宿主页面里没有 `#search-input`，`getElementById` 返回 null → 整个移植包在顶层就抛错，
 * 后面的模块（含舞台与面板）全部不会执行。
 *
 * 这些界面属于 docs/06 §6 的排除项，我们不需要它们，但也不能删模块（它们与舞台共享作用域）。
 * 解法是给移植层一个**只属于它的 document 外观**：真实元素照常返回，查不到的 id/选择器
 * 返回一个**真实但游离（detached）的元素**——不是假对象。
 *
 * 为什么必须是真元素（实测三次才定下来）：
 *   - 假对象过不了 `MutationObserver.observe(el)`（"parameter 1 is not of type 'Node'"）；
 *   - 假对象没有真正的 CSSStyleDeclaration，`panel.style.setProperty` 不存在；
 *   - 真元素自带 classList/style/dataset/事件系统，模块的行为与在原版页面里一致。
 * 游离元素同时保证：不污染宿主页面、getBoundingClientRect 全 0、isConnected=false，
 * 需要真实尺寸的路径（舞台/面板）查的是我们真正插入 DOM 的节点，不受影响。
 */
function __mrCreateDocumentFacade(doc) {
  var stubCache = new Map();
  /* 面板交给原版「控制台重组」时，节点会被搬来搬去：`organizeFxConsoleWorkspace()`
   * 先建新容器、把条目 append 过去，再删旧容器。搬移的中途有窗口期节点不在文档里，
   * 此时 getElementById 查不到 → 回落到「游离替身」→ 原版把替身塞进新容器，
   * 真控件就被永久丢掉了（实测 `#fx-overlay-fold` 整块的 13 个开关这样消失）。
   * 解法：把面板里所有带 id 的真节点登记一份，查不到文档就先查登记表。 */
  var nodeRegistry = new Map();

  function registerNodes(root) {
    if (!root || !root.querySelectorAll) return 0;
    var list = root.querySelectorAll('[id]');
    for (var i = 0; i < list.length; i++) {
      var el = list[i];
      if (el && el.id) nodeRegistry.set(el.id, el);
    }
    return nodeRegistry.size;
  }

  function stubElement(key) {
    var cached = stubCache.get(key);
    if (cached !== undefined) return cached;
    var tag = /canvas/i.test(key) ? 'canvas' : /video/i.test(key) ? 'video' : /input|range/i.test(key) ? 'input' : 'div';
    var el = doc.createElement(tag);
    if (/^[A-Za-z][\w-]*$/.test(key)) el.id = key;
    el.dataset.mrStub = '1';
    /* 游离元素内部没有任何后代：把查询也兜住，免得 `el.querySelector(...)` 返回 null 再炸 */
    el.querySelector = function (selector) {
      return stubElement(key + ' >> ' + String(selector));
    };
    el.querySelectorAll = function () {
      return [];
    };
    el.closest = function () {
      return null;
    };
    stubCache.set(key, el);
    return el;
  }

  function wrapLookup(name) {
    var original = doc[name];
    return function (selector) {
      var found = typeof original === 'function' ? original.call(doc, selector) : null;
      if (found !== null && found !== undefined) return found;
      if (typeof selector !== 'string') return found;
      /* 文档里没有，但可能是「刚被搬走、还没插回来」的真节点 */
      if (name === 'getElementById') {
        var registered = nodeRegistry.get(selector);
        if (registered !== undefined) return registered;
      }
      return stubElement(selector);
    };
  }

  var lookups = {
    getElementById: wrapLookup('getElementById'),
    querySelector: wrapLookup('querySelector')
  };

  __mrRegisterNodes = registerNodes;
  __mrNodeRegistrySize = function () {
    return nodeRegistry.size;
  };

  return new Proxy(doc, {
    get: function (t, key) {
      if (key === 'getElementById' || key === 'querySelector') return lookups[key];
      var value = t[key];
      return typeof value === 'function' ? value.bind(t) : value;
    },
    set: function (t, key, value) {
      t[key] = value;
      return true;
    }
  });
}
