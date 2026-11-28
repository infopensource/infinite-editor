import { createExtensionAPI } from './extension_api.js';

// Each module receives an owner-bound API, including during concurrent async work.
// This is the page's JavaScript realm: extensions have real DOM access.
export class ExtensionRuntime {
  constructor(options = {}) { this.options = options; this.pending = new Set(); }
  async start(source, metadata) {
    if (this.closed) throw new Error('插件激活已取消');
    this.binding = createExtensionAPI({ ...this.options, metadata, current: () => !this.closed });
    const module = { exports: {} };
    const load = name => {
      if (name === '@infinite-editor/plugin-sdk') return this.binding.api;
      throw new Error(`当前插件环境不支持模块：${name}；请将依赖打包进插件`);
    };
    new Function('module', 'exports', 'require', `${source}\n//# sourceURL=infinite-extension/${metadata.pluginId}.js`)(module, module.exports, load);
    this.module = module.exports;
    if (typeof this.module.activate !== 'function') throw new Error('插件必须导出 activate(context)');
    this.exports = await this.track(Promise.resolve().then(() => this.module.activate(this.binding.context)));
    if (this.closed) throw new Error('插件激活已取消');
    return this.exports;
  }
  track(promise) {
    if (this.closed) return Promise.reject(new Error('插件任务已取消'));
    return new Promise((resolve, reject) => {
      const pending = { reject }; this.pending.add(pending);
      Promise.resolve(promise).then(value => { if (!this.closed) resolve(value); }, reject)
        .finally(() => this.pending.delete(pending));
    });
  }
  invoke(kind, name, payload) {
    if (this.closed) return Promise.reject(new Error('插件任务已取消'));
    return this.track(Promise.resolve().then(() => this.binding.dispatch(kind, name, payload)));
  }
  dispose(error = new Error('插件任务已取消')) {
    if (this.closed) return;
    this.closed = true;
    for (const task of this.pending) task.reject(error);
    this.pending.clear(); this.binding?.dispose();
    try { Promise.resolve(this.module?.deactivate?.()).catch(() => {}); } catch { /* Already stopped. */ }
  }
}
