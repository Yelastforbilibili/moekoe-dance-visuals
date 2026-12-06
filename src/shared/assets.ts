/** 扩展内资源地址（主世界拿不到 chrome.runtime）。
 *
 * 宿主页是 `file:///.../app.asar/dist/index.html`，我们的 content script 有两条：
 * - 隔离世界（`content-isolated.js`）：有 `chrome.runtime`，能 `getURL()`；
 * - 主世界（`content-main.js` + `content-port.js`）：**没有** `chrome.runtime`，
 *   但移植层要 `fetch(chrome-extension://…/assets/skull-decimation-points.bin)`
 *   与音乐速度 worker 脚本，还得给 Sonic Workshop iframe 一个绝对地址。
 *
 * 所以由隔离世界算出地址、经 CustomEvent 桥传给主世界，这里存起来给 adapter 读。
 * 读不到的后果很隐蔽：`fetch('')` 会拿到宿主自己的 index.html（HTTP 200 / 1742 B），
 * 骷髅预设于是报 "invalid skull asset" 并永久 `failed = true`。
 */
export interface ExtensionAssets {
  /** 骷髅点云 `assets/skull-decimation-points.bin`（1,048,320 B，preset 6 用） */
  readonly skullBinUrl: string;
  /** 音乐速度 worker `vendor/music-tempo.min.js`（离线整曲节拍分析用） */
  readonly tempoScriptUrl: string;
  /** Sonic Workshop 桥页面 `vendor/sonic-workshop/mineradio-bridge.html`（preset 8 用） */
  readonly workshopBridgeUrl: string;
}

const EMPTY: ExtensionAssets = {
  skullBinUrl: '',
  tempoScriptUrl: '',
  workshopBridgeUrl: ''
};

let current: ExtensionAssets = EMPTY;
let ready = false;

/** 隔离世界推过来的地址；只认非空字符串，避免把 `undefined` 写进来。 */
export function setExtensionAssets(next: Partial<ExtensionAssets> | null | undefined): ExtensionAssets {
  if (next === null || typeof next !== 'object') return current;
  const pick = (value: unknown, fallback: string): string =>
    typeof value === 'string' && value !== '' ? value : fallback;
  current = {
    skullBinUrl: pick(next.skullBinUrl, current.skullBinUrl),
    tempoScriptUrl: pick(next.tempoScriptUrl, current.tempoScriptUrl),
    workshopBridgeUrl: pick(next.workshopBridgeUrl, current.workshopBridgeUrl)
  };
  ready = true;
  return current;
}

export function getExtensionAssets(): ExtensionAssets {
  return current;
}

/** 地址是否已被隔离世界送达（诊断用） */
export function extensionAssetsReady(): boolean {
  return ready;
}
