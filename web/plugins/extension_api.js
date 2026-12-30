import * as types from '../../packages/plugin-sdk/types.js';
import { extensionServices } from './extension_services.js';
import { activeTextEditor } from './extension_document.js';
import { createExtensionViews } from './extension_views.js';
import { backendAPI } from './extension_backend.js';
import { minimalTextChange } from '../text_change.js';

export function createExtensionAPI({ metadata, rpc, host, target = globalThis, current = () => true }) {
  const { Disposable, EventEmitter, Uri } = types;
  const subscriptions = [], commands = new Map(), actions = new Map(), listeners = new Map();
  const own = item => { subscriptions.push(item); return item; };
  const assertCurrent = () => { if (!current()) throw new Error('插件能力已撤销'); };
  const call = async (method, args = {}) => {
    assertCurrent();
    // Preserve request/response snapshots, including queued messages and sent
    // attachments. Mutable extension objects must not change an in-flight call.
    const value = await rpc(method, structuredClone(args));
    assertCurrent(); return structuredClone(value);
  };
  const register = (kind, id, handler) => {
    assertCurrent(); const map = kind === 'command' ? commands : actions;
    if (typeof id !== 'string' || typeof handler !== 'function' || map.has(id)) throw new Error('无效或重复命令');
    map.set(id, handler);
    return own(new Disposable(() => map.delete(id)));
  };
  const listen = (name, handler) => {
    assertCurrent(); if (!listeners.has(name)) listeners.set(name, new Set());
    listeners.get(name).add(handler);
    return own(new Disposable(() => listeners.get(name)?.delete(handler)));
  };
  const services = extensionServices(call, register, listen);
  const commandAPI = {
    registerCommand(id, callback, thisArg) {
      const handler = (...args) => { assertCurrent(); return callback.apply(thisArg, args); };
      const local = register('command', id, handler);
      const qualified = id.includes('.') ? id : `${metadata.pluginId}.${id}`;
      let exported;
      if (host) {
        if (host.extensionCommands.has(qualified)) { local.dispose(); throw new Error(`命令已存在：${qualified}`); }
        const item = { owner: metadata.pluginId, handler };
        host.extensionCommands.set(qualified, item);
        exported = own(new Disposable(() => { if (host.extensionCommands.get(qualified) === item) host.extensionCommands.delete(qualified); }));
      }
      return own(Disposable.from(local, ...(exported ? [exported] : [])));
    },
    registerTextEditorCommand(id, callback, thisArg) {
      return this.registerCommand(id, (...args) => {
        const editor = activeTextEditor(host, current, target);
        if (!editor) return;
        return editor.edit(builder => callback.call(thisArg, editor, builder, ...args));
      });
    },
    async executeCommand(id, ...args) {
      assertCurrent();
      if (commands.has(id)) return commands.get(id)(...args);
      if (!host) throw new Error(`未知命令：${id}`);
      return host.executeCommand(id, ...args);
    },
    async getCommands() { assertCurrent(); return [...new Set([...commands.keys(), ...(host?.extensionCommands.keys() ?? []), ...[...(host?.registry.entries ?? [])].flatMap(([id, entry]) => (entry.package.manifest.commands ?? []).map(c => c.id.includes('.') ? c.id : `${id}.${c.id}`))])]; },
  };
  const changed = own(new EventEmitter()), configurationChanged = own(new EventEmitter());
  const memento = suffix => {
    const key = `infinite-editor.extension-${suffix}.${metadata.pluginId}`;
    const read = () => { try { return JSON.parse(host?.storage?.getItem(key) || '{}'); } catch { return {}; } };
    return { keys: () => Object.keys(read()), get: (name, fallback) => { const data = read(); return Object.hasOwn(data, name) ? data[name] : fallback; },
      async update(name, value) { assertCurrent(); const data = read(); if (value === undefined) delete data[name]; else Object.defineProperty(data, name, { value, enumerable: true, configurable: true }); host?.storage?.setItem(key, JSON.stringify(data)); } };
  };
  const getConfiguration = (section = '') => {
    const config = host?.connections.getConfig(host.manifest(metadata.pluginId)).settings ?? {};
    const key = name => section ? `${section}.${name}` : name;
    return {
      get: (name, fallback) => (host?.connections.getConfig(host.manifest(metadata.pluginId)).settings ?? config)[key(name)] ?? fallback,
      has: name => Object.hasOwn(host?.connections.getConfig(host.manifest(metadata.pluginId)).settings ?? config, key(name)),
      inspect: name => ({ key: key(name), globalValue: (host?.connections.getConfig(host.manifest(metadata.pluginId)).settings ?? config)[key(name)] }),
      async update(name, value) {
        assertCurrent(); if (!host) throw new Error('设置宿主不可用');
        const manifest = host.manifest(metadata.pluginId), next = host.connections.getConfig(manifest);
        await host.connections.configure(manifest, { ...next, settings: { ...next.settings, [key(name)]: value } });
        configurationChanged.fire({ affectsConfiguration: candidate => candidate === key(name) || key(name).startsWith(`${candidate}.`) });
      },
    };
  };
  const views = createExtensionViews({ target, host, metadata, commandAPI, own, current });
  const api = {
    ...types, ...services, context: Object.freeze({ ...metadata }), commands: commandAPI,
    window: {
      ...views.window,
      get activeTextEditor() { return activeTextEditor(host, current, target); },
      get visibleTextEditors() { const editor = this.activeTextEditor; return editor ? [editor] : []; },
      async showInformationMessage(message, ...items) { await services.ui.notify(message); return views.choose(message, items); },
      async showWarningMessage(message, ...items) { return this.showInformationMessage(message, ...items); },
      async showErrorMessage(message, ...items) { return this.showInformationMessage(message, ...items); },
      showQuickPick: views.quickPick, showInputBox: views.inputBox,
      async showTextDocument(document) {
        const editor = activeTextEditor(host, current, target);
        if (!editor || editor.document.uri.toString() !== document.uri.toString()) throw new Error('只能显示当前打开的文档');
        return editor;
      },
    },
    workspace: {
      get textDocuments() { const editor = activeTextEditor(host, current, target); return editor ? [editor.document] : []; },
      getConfiguration,
      onDidChangeTextDocument: changed.event, onDidChangeConfiguration: configurationChanged.event,
      async openTextDocument(uri) {
        const editor = activeTextEditor(host, current, target);
        if (editor && (!uri || String(uri) === editor.document.uri.toString())) return editor.document;
        throw new Error('此版本 openTextDocument 仅支持当前文档');
      },
      async applyEdit(edit) {
        const entries = edit.entries(); if (!entries.length) return true;
        const editor = activeTextEditor(host, current, target);
        if (!editor || entries.length !== 1 || entries[0][0].toString() !== editor.document.uri.toString()) return false;
        return editor.applyEdits(entries[0][1]);
      },
      fs: {
        async readFile(uri) {
          const path = uri.path.replace(/^\//, '');
          await services.files.status(); let result = '', offset = 0;
          for (;;) { const part = await services.files.read(path, offset, 16000); result += part.content; offset += part.content.length; if (offset >= part.total || !part.content.length) break; }
          return new TextEncoder().encode(result);
        },
        async writeFile(uri, content) {
          const path = uri.path.replace(/^\//, ''); await services.files.status();
          let version = null;
          try { version = (await services.files.read(path, 0, 1)).version; } catch (error) { if (!/不存在|not found|No such file/i.test(error.message)) throw error; }
          const result = await services.files.write(path, new TextDecoder('utf-8', { fatal: true }).decode(content), version);
          if (!result.applied) throw new Error('文件写入未完成');
        },
        async readDirectory(uri) { await services.files.status(); const result = await services.files.list(uri.path.replace(/^\//, '')); return result.entries.map(item => [item.name, item.directory ? types.FileType.Directory : types.FileType.File]); },
      },
    },
    extensions: {
      get all() { return [...(host?.registry.entries.keys() ?? [])].map(id => this.getExtension(id)); },
      getExtension(id) {
        const entry = host?.registry.entries.get(id); if (!entry) return undefined;
        return { id, packageJSON: entry.package.manifest, extensionUri: new Uri('infinite-extension', id, '/'),
          get isActive() { return host.state(id).status === 'active'; },
          get exports() { return host.state(id).runtime?.exports; },
          async activate() { assertCurrent(); await host.activate(id); return host.state(id).runtime?.exports; } };
      },
    },
    dom: views.dom,
    env: { appName: 'Infinite Editor', language: target.document?.documentElement.lang || 'zh-CN', uiKind: 1 },
  };
  const context = {
    hasPermission(permission) { assertCurrent(); return host?.registry?.entries.get(metadata.pluginId)?.grants.includes(permission) ?? false; },
    subscriptions, api, extensionMode: 1, extensionPath: metadata.pluginId,
    extensionUri: new Uri('infinite-extension', metadata.pluginId, '/'),
    globalState: memento('global'), workspaceState: memento('workspace'),
    asAbsolutePath: path => new Uri('infinite-extension', metadata.pluginId, `/${path}`).toString(),
    get extension() { return api.extensions.getExtension(metadata.pluginId); },
  };
  if (host && target.InfinitePluginNative?.spawnClaude) {
    api.network.claude = (connection, body, session, onTool, onProgress, signal) => {
      assertCurrent();
      return host.runClaude(metadata.pluginId, connection, structuredClone(body), session, { onTool, onProgress, signal });
    };
  }
  api.process = backendAPI({ target, api, metadata, own, current });
  let previousDocument = api.window.activeTextEditor?.document;
  return {
    api, context,
    async dispatch(kind, name, payload) {
      assertCurrent();
      if (kind === 'command' || kind === 'action') {
        const handler = (kind === 'command' ? commands : actions).get(name);
        if (!handler) throw new Error('插件未注册此命令或操作');
        return await handler(payload);
      }
      if (kind === 'event') {
        if (name === 'document.changed') {
          const document = api.window.activeTextEditor?.document;
          if (document) {
            const delta = previousDocument && previousDocument.uri.toString() === document.uri.toString() ? minimalTextChange(previousDocument.getText(), document.getText()) : null;
            if (delta) changed.fire({ document, contentChanges: [{ range: new types.Range(previousDocument.positionAt(delta.from), previousDocument.positionAt(delta.to)), rangeOffset: delta.from, rangeLength: delta.to - delta.from, text: delta.insert }], reason: undefined });
            previousDocument = document;
          }
        }
        for (const handler of listeners.get(name) ?? []) { assertCurrent(); await handler(payload); }
      }
    },
    dispose() { for (const item of subscriptions.splice(0).reverse()) { try { item?.dispose(); } catch { /* Continue cleanup. */ } } commands.clear(); actions.clear(); listeners.clear(); },
  };
}
