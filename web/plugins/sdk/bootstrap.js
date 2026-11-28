// Runs inside QuickJS. No browser objects or credential values enter this VM.
export const SDK_BOOTSTRAP = String.raw`
(() => {
  const commands = new Map(), actions = new Map(), listeners = new Map();
  const call = (method, args = {}) => __hostRpc(method, JSON.stringify(args)).then(JSON.parse);
  const deepFreeze = value => {
    if (value && typeof value === 'object') { Object.values(value).forEach(deepFreeze); Object.freeze(value); }
    return value;
  };
  const context = deepFreeze(JSON.parse(__pluginContext));
  const api = {
    context,
    commands: Object.freeze({ register(id, handler) {
      if (typeof id !== 'string' || typeof handler !== 'function' || commands.has(id)) throw new Error('无效或重复命令');
      commands.set(id, handler);
      return () => commands.delete(id);
    } }),
    ui: Object.freeze({
      render: (panel, tree) => call('ui.render', { panel, tree }),
      getState: () => call('ui.getState'),
      setState: value => call('ui.setState', { value }),
      onAction(id, handler) { actions.set(id, handler); return () => actions.delete(id); },
      notify: message => call('ui.notify', { message }),
    }),
    document: Object.freeze({
      open: () => call('document.open'),
      read: (session, offset = 0, length = 16000) => call('document.read', { session, offset, length }),
      selection: session => call('document.selection', { session }),
      outline: session => call('document.outline', { session }),
      propose: (session, summary, edits) => call('document.propose', { session, summary, edits }),
    }),
    network: Object.freeze({ request: (connection, path, method = 'GET', body = null, session = null) =>
      call('network.request', { connection, path, method, body, session }),
      async stream(connection, path, body, session, onEvent) {
        if (typeof onEvent !== 'function') throw new Error('流式请求需要事件处理器');
        const opened = await call('network.stream.open', { connection, path, body, session });
        try {
          for (;;) { const batch = await call('network.stream.read', { stream: opened.stream }); for (const event of batch.events) await onEvent(event); if (batch.done) break; }
        } finally { await call('network.stream.close', { stream: opened.stream }).catch(() => {}); }
      }
    }),
    package: Object.freeze({
      status: () => call('package.status'),
      list: (path = '') => call('package.list', { path }),
      read: (path, encoding = 'utf8', offset = 0, length = 16000) => call('package.read', { path, encoding, offset, length }),
      write: (path, content, expected = null, encoding = 'utf8') => call('package.write', { path, content, expected, encoding }),
      delete: (path, expected) => call('package.delete', { path, expected }),
    }),
    files: Object.freeze({
      status: () => call('files.status'),
      list: (path = '') => call('files.list', { path }),
      read: (path, offset = 0, length = 16000) => call('files.read', { path, offset, length }),
      write: (path, content, expected = null) => call('files.write', { path, content, expected }),
    }),
    changes: Object.freeze({ get: id => call('changes.get', { id }), list: () => call('changes.list'), show: (id, hunk = 0) => call('changes.show', { id, hunk }), hide: () => call('changes.hide') }),
    attachments: Object.freeze({ read: context => call('attachments.read', { context }) }),
    settings: Object.freeze({ get: () => call('settings.get') }),
    storage: Object.freeze({ get: key => call('storage.get', { key }), set: (key, value) => call('storage.set', { key, value }) }),
    events: Object.freeze({ on(name, handler) {
      if (!['document.changed', 'proposal.applied', 'proposal.discarded'].includes(name) || typeof handler !== 'function') throw new Error('未知事件');
      if (!listeners.has(name)) listeners.set(name, new Set());
      listeners.get(name).add(handler);
      return () => listeners.get(name).delete(handler);
    } }),
  };
  Object.defineProperty(globalThis, 'infinite', { value: Object.freeze(api), writable: false });
  Object.defineProperty(globalThis, '__dispatchPlugin', { value: async (kind, id, payload) => {
    if (kind === 'command' || kind === 'action') {
      const handler = (kind === 'command' ? commands : actions).get(id);
      if (!handler) throw new Error('插件未注册此命令或操作');
      return await handler(payload);
    }
    if (kind === 'event') for (const handler of listeners.get(id) ?? []) await handler(payload);
  } });
})();
`;
