// 构建期注入的全局常量（见 build.mjs 的 define）
export {};

declare global {
  const __DEV__: boolean;
  const __VERSION__: string;

  interface Window {
    /** 宿主 preload 暴露到主世界的酷狗 API 桥（仅主世界可读） */
    kugouapi?: import('./shared/api').KugouApiBridge;
    /** 宿主 preload 暴露的 electron 能力（仅主世界可读） */
    electronAPI?: import('./shared/api').ElectronApiBridge;
    /** 开发期调试句柄，仅 __DEV__ 构建存在 */
    __moelyrics?: import('./shared/types').DevHandle;
  }
}
