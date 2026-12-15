import { Disposable, Position, Range } from '../../packages/plugin-sdk/types.js';

// JSON-RPC over stdin/stdout keeps backend implementation language independent.
export function backendAPI({ target, api, metadata, own, current }) {
  const active = new Set();
  own(new Disposable(() => { for (const connection of active) connection.dispose(); }));
  return {
    async connect(command, args = []) {
      if (!current()) throw new Error('插件能力已撤销');
      if (!target.InfinitePluginNative?.spawn) throw new Error('本地后台程序需要桌面版');
      let sequence = 0, stopped = false; const pending = new Map();
      const fail = error => { stopped = true; for (const item of pending.values()) { clearTimeout(item.timer); item.reject(error); } pending.clear(); };
      const request = (method, params = []) => {
        if (stopped || !current()) return Promise.reject(new Error('插件后台程序已停止'));
        const id = ++sequence;
        return new Promise((resolve, reject) => {
          const timer = setTimeout(() => { pending.delete(id); reject(new Error(`后台程序调用超时：${method}`)); }, 60000);
          pending.set(id, { resolve, reject, timer });
          try { transport.postMessage({ jsonrpc: '2.0', id, method, params }); }
          catch (error) { clearTimeout(timer); pending.delete(id); reject(error); }
        });
      };
      const incoming = async message => {
        if (stopped || !current()) return;
        if (!message.method) {
          const item = pending.get(message.id); if (!item) return;
          clearTimeout(item.timer); pending.delete(message.id);
          message.error ? item.reject(new Error(message.error.message)) : item.resolve(message.result); return;
        }
        try {
          const params = message.params ?? []; if (!Array.isArray(params)) throw new Error('后台程序 params 必须为数组');
          const [namespace, method, ...extra] = message.method.split('.');
          let result;
          if (message.method === 'commands.registerCommand') {
            own(api.commands.registerCommand(params[0], (...args) => request('command', [params[0], ...args]))); result = null;
          } else if (message.method === 'ui.onAction') {
            own(api.ui.onAction(params[0], payload => request('action', [params[0], payload]))); result = null;
          } else if (message.method === 'events.on') {
            own(api.events.on(params[0], payload => request('event', [params[0], payload]))); result = null;
          } else if (message.method === 'window.activeTextEditor') {
            const editor = api.window.activeTextEditor;
            result = editor ? { uri: editor.document.uri.toString(), version: editor.document.version, text: editor.document.getText(), selection: editor.selection } : null;
          } else if (message.method === 'textEditor.edit') {
            const editor = api.window.activeTextEditor;
            result = !!editor && await editor.edit(builder => { for (const edit of params[0]) builder.replace(new Range(new Position(edit.range.start.line, edit.range.start.character), new Position(edit.range.end.line, edit.range.end.character)), edit.newText); });
          } else if (!extra.length && ['document', 'network', 'files', 'package', 'changes', 'attachments', 'settings', 'storage', 'commands', 'window', 'ui'].includes(namespace) && Object.hasOwn(api[namespace], method) && typeof api[namespace][method] === 'function') {
            result = await api[namespace][method](...params);
          } else throw new Error(`此接口不能通过 JSON 调用：${message.method}`);
          if (message.id !== undefined && current() && !stopped) transport.postMessage({ jsonrpc: '2.0', id: message.id, result: result ?? null });
        } catch (error) {
          if (message.id !== undefined && current() && !stopped) transport.postMessage({ jsonrpc: '2.0', id: message.id, error: { code: -32000, message: error.message } });
        }
      };
      const transport = target.InfinitePluginNative.spawn(command, args, message => { void incoming(message); }, fail);
      const disposal = new Disposable(() => {
        active.delete(disposal);
        fail(new Error('插件后台程序已停止'));
        transport.dispose();
      });
      active.add(disposal);
      try { await transport.ready; await request('activate', [metadata]); }
      catch (error) { disposal.dispose(); throw error; }
      return { request, dispose: () => disposal.dispose() };
    },
  };
}
