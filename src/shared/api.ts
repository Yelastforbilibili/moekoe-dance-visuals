/** 宠主 API 桥的类型与端点常量（仅主世界可读）。
 *
 * 这些端点是宿主官方插件文档公开的用法：`kugouapi.request(path, { params })`。
 * 统一收口在本文件，禁止在其他地方散落字符串。
 */

export interface KugouApiRequestOptions {
  readonly params?: Readonly<Record<string, string | number>>;
}

export interface KugouApiResponse {
  readonly status?: number;
  readonly body?: unknown;
}

/** 宿主 preload 暴露到主世界的酷狗 API 桥 */
export interface KugouApiBridge {
  request(path: string, options: KugouApiRequestOptions): Promise<KugouApiResponse>;
}

/** 宿主 preload 暴露到主世界的 electron 能力（只声明我们用到的） */
export interface ElectronApiBridge {
  getApiModeUrl?(): Promise<unknown>;
  reloadExtensions?(): Promise<unknown>;
}

/** 取歌词需要的两个端点（宿主插件文档公开） */
export const KUGOU_ENDPOINTS = {
  searchLyric: '/search/lyric',
  lyric: '/lyric'
} as const;

/** 歌词请求参数名（集中定义，避免魔法字符串） */
export const KUGOU_LYRIC_PARAMS = {
  hash: 'hash',
  id: 'id',
  accessKey: 'accesskey',
  format: 'fmt',
  decode: 'decode',
  formatKrc: 'krc'
} as const;

/** `/search/lyric` 响应体（宽松解析，字段可能缺失） */
export interface SearchLyricBody {
  readonly candidates?: readonly { readonly id?: string | number; readonly accesskey?: string }[];
}

/** `/lyric` 响应体（`decodeContent` 为服务端已解密的明文） */
export interface LyricBody {
  readonly decodeContent?: string;
  readonly content?: string;
}
