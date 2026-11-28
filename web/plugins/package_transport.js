// Web builds keep package files in document state; filesystem access stays native.
window.InfinitePackage?.dispose?.();
const pending = new Map(); let sequence = 0, closed = false;
const close = () => {
  closed = true;
  for (const finish of [...pending.values()]) finish('文档包通道已关闭');
};
const transport = {
  request(data, signal) {
    if (closed) return Promise.reject(new Error('文档包通道已关闭'));
    if (signal?.aborted) return Promise.reject(new Error('请求已停止'));
    if (['write', 'delete'].includes(data.action) && data.approval !== 'auto'
      && !window.confirm(`包内文件${data.action === 'delete' ? '删除' : '修改'}：${data.path}\n\n${(data.content || '删除此文件').slice(0, 2000)}`)) return Promise.resolve({ applied: false, cancelled: true });
    return new Promise((resolve, reject) => {
      const id = ++sequence;
      let settled = false;
      const finish = (error, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        signal?.removeEventListener('abort', abort);
        pending.delete(id);
        error ? reject(new Error(error)) : resolve(value);
      };
      const abort = () => finish('请求已停止');
      const timeout = setTimeout(() => finish('请求超时'), 30000);
      signal?.addEventListener('abort', abort, { once: true });
      pending.set(id, finish);
      try { dioxus.send({ ...data, id }); }
      catch (error) { finish(error.message || String(error)); }
    });
  },
  dispose() {
    if (closed) return;
    close();
    dioxus.send({ shutdown: true });
  },
};
window.InfinitePackage = transport;
try {
  for (;;) {
    const message = await dioxus.recv();
    if (message.shutdown) break;
    pending.get(message.id)?.(message.error, message.value);
  }
} finally {
  close();
  if (window.InfinitePackage === transport) delete window.InfinitePackage;
}
