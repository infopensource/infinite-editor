// Citation.js imports Node HTTP adapters even when using only its local parsers.
export const Headers = globalThis.Headers;
export default function offline() { throw Error("文献导入仅支持本地文件"); }
offline.Headers = Headers;
