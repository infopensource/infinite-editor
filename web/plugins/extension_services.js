// Host services also used by the built-in Agent: review, streaming, attachments,
// credentials and package/file operations retain their existing user experience.
export function extensionServices(call, register, listen) {
  return {
    ui: {
      render: (panel, tree) => call('ui.render', { panel, tree }),
      getState: () => call('ui.getState'), setState: value => call('ui.setState', { value }),
      onAction: (id, handler) => register('action', id, handler),
      notify: message => call('ui.notify', { message }),
    },
    document: {
      open: (options = {}) => call('document.open', options),
      read: (session, offset = 0, length = 16000) => call('document.read', { session, offset, length }),
      selection: session => call('document.selection', { session }), outline: session => call('document.outline', { session }),
      propose: (session, summary, edits) => call('document.propose', { session, summary, edits }),
    },
    network: {
      status: connection => call('network.status', { connection }),
      request: (connection, path, method = 'GET', body = null, session = null) => call('network.request', { connection, path, method, body, session }),
      async stream(connection, path, body, session, onEvent, signal) {
        signal?.throwIfAborted();
        const opened = await call('network.stream.open', { connection, path, body, session });
        let closing;
        const close = () => closing ??= call('network.stream.close', { stream: opened.stream }).catch(() => {});
        signal?.addEventListener('abort', close, { once: true });
        try {
          for (;;) {
            signal?.throwIfAborted();
            const batch = await call('network.stream.read', { stream: opened.stream });
            for (const event of batch.events) {
              signal?.throwIfAborted();
              await onEvent(event);
            }
            if (batch.done) break;
          }
        } finally {
          signal?.removeEventListener('abort', close);
          await close();
        }
      },
    },
    package: {
      status: () => call('package.status'), list: (path = '') => call('package.list', { path }),
      read: (path, encoding = 'utf8', offset = 0, length = 16000) => call('package.read', { path, encoding, offset, length }),
      write: (path, content, expected = null, encoding = 'utf8') => call('package.write', { path, content, expected, encoding }),
      applyTheme: (path, theme, expected) => call('package.write', {
        path, content: JSON.stringify(theme, null, 2), expected, encoding: 'theme-json',
      }),
      delete: (path, expected) => call('package.delete', { path, expected }),
    },
    files: {
      status: () => call('files.status'), list: (path = '') => call('files.list', { path }),
      read: (path, offset = 0, length = 16000) => call('files.read', { path, offset, length }),
      write: (path, content, expected = null) => call('files.write', { path, content, expected }),
    },
    changes: { discard: id => call('changes.discard', { id }), get: id => call('changes.get', { id }), list: () => call('changes.list'), show: (id, hunk = 0) => call('changes.show', { id, hunk }), hide: () => call('changes.hide') },
    attachments: { read: context => call('attachments.read', { context }) },
    settings: { get: () => call('settings.get') },
    storage: { get: key => call('storage.get', { key }), set: (key, value) => call('storage.set', { key, value }) },
    events: { on: listen },
  };
}
