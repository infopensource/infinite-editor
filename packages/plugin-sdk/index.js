/** @type {import('./index.d.ts').definePlugin} */
export function definePlugin(activate) {
  if (typeof activate !== 'function') throw new TypeError('插件入口必须为 activate(sdk) 函数');
  return activate;
}
