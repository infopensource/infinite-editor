// Trusted desktop IPC. Guests only receive bounded SDK JSON, never this bridge.
window.InfinitePluginNative?.dispose?.();
const pending = new Map(); let sequence = 0;
const request = (kind, data, signal, milliseconds = 65000) => new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('已停止请求'));
    const id = ++sequence;
    const finish = (error, value) => { pending.delete(id); clearTimeout(timeout); signal?.removeEventListener('abort', abort); error ? reject(error) : resolve(value); };
    const abort = () => { dioxus.send({ kind: 'cancel', id }); finish(new Error('已停止请求')); };
    const timeout = setTimeout(() => { dioxus.send({ kind: 'cancel', id }); finish(new Error('请求超时')); }, milliseconds);
    pending.set(id, response => finish(response.error ? new Error(response.error) : null, response.value));
    signal?.addEventListener('abort', abort, { once: true }); dioxus.send({ kind, id, ...data });
});
const native = (data, signal) => request('request', data, signal);
native.files = (data, signal) => request('files', data, signal, 300000);
native.package = (data, signal) => request('package', data, signal, 300000);
native.credentials = Object.freeze({
    get: (plugin, connection) => request('credential', { action: 'get', plugin, connection }, null, 30000),
    set: (plugin, connection, key) => request('credential', { action: 'set', plugin, connection, key }, null, 30000),
    delete: (plugin, connection) => request('credential', { action: 'delete', plugin, connection }, null, 30000),
    deletePlugin: plugin => request('credential', { action: 'delete-plugin', plugin, connection: 'all' }, null, 30000),
});
native.stream = async function* (data, signal) {
    if (signal?.aborted) throw new Error('已停止请求');
    const id = ++sequence, queue = []; let wake, done = false, error, bytes = 0, queuedBytes = 0;
    const end = message => { done = true; error = message; wake?.(); };
    const abort = () => { dioxus.send({ kind: 'cancel', id }); end('已停止请求'); };
    const total = setTimeout(() => { dioxus.send({ kind: 'cancel', id }); end('请求超时'); }, 305000);
    pending.set(id, response => {
        if (response.error) return end(response.error);
        if (response.chunk != null) {
            const value = Uint8Array.from(atob(response.chunk), c => c.charCodeAt(0)); bytes += value.length; queuedBytes += value.length;
            if (bytes > 2 * 1024 * 1024 || queuedBytes > 2 * 1024 * 1024) { dioxus.send({ kind: 'cancel', id }); return end('API 响应超过大小限制'); }
            queue.push(value); wake?.(); wake = null;
        } else end();
    });
    signal?.addEventListener('abort', abort, { once: true }); dioxus.send({ kind: 'request', id, ...data, stream: true });
    try {
        for (;;) {
            while (!queue.length && !done) await new Promise(resolve => { wake = resolve; });
            if (signal?.aborted) throw new Error('已停止请求');
            if (queue.length) { const value = queue.shift(); queuedBytes -= value.length; yield value; }
            else { if (error) throw new Error(error); break; }
        }
    } finally { clearTimeout(total); signal?.removeEventListener('abort', abort); if (!done) dioxus.send({ kind: 'cancel', id }); pending.delete(id); }
};
native.dispose = () => { dioxus.send({ kind: 'shutdown' }); };
window.InfinitePluginNative = native;
try {
    for (;;) { const response = await dioxus.recv(); if (response.shutdown) break; pending.get(response.id)?.(response); }
} finally {
    for (const finish of [...pending.values()]) finish({ error: '网络通道已关闭' }); pending.clear();
    if (window.InfinitePluginNative === native) delete window.InfinitePluginNative;
}
