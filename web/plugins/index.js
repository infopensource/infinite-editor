import { documentChanges } from '../changes/store.js';
import { PluginRegistry } from './registry.js';
import { PluginHost } from './host.js';
import { ConnectionBroker } from './connections.js';
import { LazyWorkerRuntime } from './runtime.js';
import { createPluginPanel } from './panel.js';
import { documentScheduler } from '../document_scheduler.js';
import { validatePackage } from './manifest.js';
import { createSecretStore } from './secrets.js';
export function installPluginHost(target) {
  if (target.InfinitePlugins) return;
  let mounted, mounting, generation = 0;
  async function mount() {
    if (mounted) return;
    if (mounting) return mounting.promise;
    const epoch = ++generation, controller = new AbortController(), pending = { controller };
    pending.promise = (async () => {
      const root = document.getElementById('plugin-panel'); if (!root) return;
      const current = () => epoch === generation && root.isConnected && !controller.signal.aborted;
      let storage; try { storage = target.localStorage; } catch { /* Session-only. */ }
      const registry = new PluginRegistry(storage); await registry.load();
      const catalog = new Map();
      let catalogURLs = [];
      try {
        const base = new URL(`${root.dataset.packages.replace(/\/+$/, '')}/`, target.location.href);
        const listing = await (await fetch(new URL('catalog.json', base), { signal: controller.signal })).json();
        if (!Array.isArray(listing) || listing.length > 32 || listing.some(name => typeof name !== 'string' || !/^[a-z][a-z0-9.-]+\.infplugin\.json$/.test(name))) throw new Error('无效的可选插件目录');
        catalogURLs = listing.map(name => new URL(name, base).href);
      } catch { registry.warning = '可选插件目录无法读取；仍可管理已安装包或从本地安装'; }
      for (const url of catalogURLs) {
        if (!current()) return;
        try {
          const response = await fetch(url, { signal: controller.signal }); if (!response.ok) throw new Error('无法读取可选插件包');
          const pkg = await validatePackage(await response.json()); catalog.set(pkg.manifest.id, pkg); await registry.install(pkg, { seed: true });
        } catch { registry.warning = '部分可选插件包无法加载；可从本地重新安装'; }
      }
      // The worker contains only the trusted runtime and WASM engine. Guest
      // package files are sent as data and evaluated exclusively inside QuickJS.
      if (!current()) return;
      let workerURL, loadingWorker;
      const loadWorkerURL = () => loadingWorker ??= (async () => {
        const response = await fetch(root.dataset.worker, { signal: controller.signal });
        if (!response.ok) throw new Error('执行引擎无法加载，插件管理仍可使用');
        const source = await response.text();
        if (!current()) throw new Error('插件宿主已卸载');
        workerURL = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
        return workerURL;
      })().catch(error => { loadingWorker = null; throw error; });
      const scheduler = documentScheduler(target);
      const editor = {
        changes: documentChanges(target),
        snapshot() {
          if (scheduler.transition || !scheduler.scope?.current()) throw new Error('请先打开文档并等待编辑器就绪');
          if (!scheduler.scope.hooks.prepare?.()?.ok) throw new Error('请先完成输入并等待编辑器就绪');
          const snapshot = target.InfiniteMarkdownEditor?.getSnapshot(); if (!snapshot) throw new Error('文档尚未准备好');
          return { documentRevision: snapshot.documentRevision, editRevision: snapshot.editRevision,
            name: document.querySelector('.file-sidebar')?.dataset.documentName || '当前文档',
            markdown: snapshot.markdown, selection: { ...snapshot.selection } };
        },
        apply: (snapshot, edits) => target.InfiniteMarkdownEditor.applyPluginEdits(snapshot, edits),
      };
      const connections = new ConnectionBroker({ storage, native: () => target.InfinitePluginNative,
        secrets: createSecretStore({ native: () => target.InfinitePluginNative, indexedDB: target.indexedDB, crypto: target.crypto }) });
      const host = new PluginHost({ registry, editor, connections, storage,
        packageFiles: (args, signal) => {
          const bridge = target.InfinitePluginNative?.package || target.InfinitePackage?.request;
          return bridge ? bridge({ ...args, ...(args.action === 'status' ? {} : { snapshot: editor.snapshot() }) }, signal) : Promise.resolve({ available: false });
        },
        files: (args, signal) => target.InfinitePluginNative?.files
          ? target.InfinitePluginNative.files(args, signal)
          : args.action === 'status' ? Promise.resolve({ available: false, reason: '本地文件工具需要桌面版' }) : Promise.reject(new Error('本地文件工具需要桌面版')),
        createRuntime: options => new LazyWorkerRuntime({ loadWorkerURL, ...options }) });
      let stamp = `${scheduler.documentRevision}:${scheduler.editRevision}`;
      const onDocument = () => {
        const next = `${scheduler.documentRevision}:${scheduler.editRevision}`; if (next === stamp) return;
        stamp = next; host.documentChanged({ documentRevision: scheduler.documentRevision, editRevision: scheduler.editRevision });
      };
      scheduler.listeners.add(onDocument);
      mounted = createPluginPanel({ target, root, host, registry, connections, catalog,
        onDispose: () => { controller.abort(); scheduler.listeners.delete(onDocument); if (workerURL) URL.revokeObjectURL(workerURL); } });
    })().finally(() => { if (mounting === pending) mounting = null; });
    mounting = pending;
    return pending.promise;
  }
  target.InfinitePlugins = Object.freeze({ mount, unmount() {
    generation++; mounting?.controller.abort(); mounting = null; mounted?.dispose(); mounted = null;
  } });
}
if (typeof window !== 'undefined') installPluginHost(window);
