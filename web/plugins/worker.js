import { QuickJSSandbox } from './sandbox.js';
let sandbox, rpcSequence = 0;
const replies = new Map();
const rpc = (method, args) => new Promise((resolve, reject) => {
  const id = ++rpcSequence; replies.set(id, { resolve, reject });
  self.postMessage({ type: 'rpc', id, method, args });
});
self.onmessage = async ({ data }) => {
  try {
    if (data.type === 'start') {
      if (sandbox) throw new Error('插件运行时已经启动');
      sandbox = await QuickJSSandbox.create({ rpc, context: data.context,
        fault: () => self.postMessage({ type: 'fatal', error: '插件超过资源限制或运行异常' }) });
      await sandbox.start(data.source); self.postMessage({ type: 'result', id: data.id, value: null });
    } else if (data.type === 'invoke') {
      const value = await sandbox.invoke(data.kind, data.name, data.payload);
      self.postMessage({ type: 'result', id: data.id, value });
    } else if (data.type === 'reply') {
      const pending = replies.get(data.id); if (!pending) return;
      replies.delete(data.id); data.error ? pending.reject(new Error(data.error)) : pending.resolve(data.value);
    } else if (data.type === 'stop') {
      if (sandbox && !sandbox.closed) {
        try { await sandbox.expression('InfinitePluginModule.deactivate?.()', 50); } catch { /* Host already revoked capabilities. */ }
        sandbox.dispose();
      }
      self.close();
    }
  } catch (error) { self.postMessage({ type: 'result', id: data.id, error: String(error.message).slice(0, 300) }); }
};
