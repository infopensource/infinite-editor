// Dedicated connection protocol for the official Claude Agent SDK. The guest
// receives only sanitized progress and editor tool requests, never the key.
const errors = {
  quota: 'Claude API 额度不足，请检查余额或切换模型',
  auth: 'Claude API 认证失败，请检查连接密钥',
  permission: '当前 API 密钥无权使用此 Claude 模型',
  rate: 'Claude API 请求过于频繁，请稍后重试',
  busy: 'Claude 服务繁忙，请稍后重试',
  request: 'Claude API 拒绝请求，请检查模型 ID 和连接配置',
  limit: 'Claude 已达到任务执行上限，请缩小任务范围',
  empty: 'Claude 返回空回复，请重试',
  failed: 'Claude Agent 请求失败，请检查连接和后台安装',
};

export async function runClaudeProcess(native, config, body, { onTool, onProgress, signal }) {
  if (!native?.spawnClaude) throw new Error('Claude Agent 执行引擎需要桌面版');
  signal?.throwIfAborted();
  const redact = value => typeof value === 'string' ? value.split(config.key).join('[redacted]')
    : Array.isArray(value) ? value.map(redact)
    : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, v]) => [redact(key), redact(v)])) : value;
  let transport, settled = false, sequence = 0, queued = Promise.resolve(), timer;
  try {
    return await new Promise((resolve, reject) => {
      const finish = (error, result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        if (error) reject(error); else resolve(result);
      };
      const abort = () => {
        try { transport?.postMessage({ kind: 'cancel' }); } catch { /* Already exited. */ }
        finish(new Error('已停止 Claude 请求'));
      };
      transport = native.spawnClaude(config, message => {
        // Progress and tool handling must finish in order, including document approvals.
        queued = queued.then(async () => {
          if (settled) return;
          signal?.throwIfAborted();
          const event = redact(message);
          if (event.kind === 'progress') {
            const update = event.update;
            if (update?.kind === 'request') await onProgress({ kind: 'request' });
            else if (update?.kind === 'text' && typeof update.content === 'string' && update.content.length <= 60000) await onProgress(update);
            else throw new Error('Claude 进度消息无效');
          } else if (event.kind === 'tool') {
            if (++sequence > 32 || event.id !== String(sequence) || typeof event.name !== 'string'
              || !event.args || typeof event.args !== 'object' || Array.isArray(event.args)
              || JSON.stringify(event.args).length > 120000) throw new Error('Claude 工具请求无效或达到上限');
            const result = await onTool({ id: event.id, name: event.name, args: event.args });
            signal?.throwIfAborted();
            if (!settled) transport.postMessage({ kind: 'result', id: event.id, result });
          } else if (event.kind === 'done') {
            if (typeof event.content !== 'string' || !event.content.trim() || event.content.length > 60000) throw new Error('Claude 回复无效');
            finish(null, event.content);
          } else if (event.kind === 'error') {
            finish(new Error(Object.hasOwn(errors, event.code) ? errors[event.code] : errors.failed));
          } else throw new Error('Claude 后台消息无效');
        }).catch(error => finish(error));
      }, error => {
        // Native startup errors are local and useful. Wait for the last queued
        // result if the process exits immediately after writing it.
        void queued.then(() => finish(new Error(redact(error.message))));
      });
      signal?.addEventListener('abort', abort, { once: true });
      timer = setTimeout(() => {
        try { transport.postMessage({ kind: 'cancel' }); } catch { /* Already exited. */ }
        finish(new Error('Claude Agent 请求超时'));
      }, 300000);
      void transport.ready.then(() => {
        if (!settled) transport.postMessage({ kind: 'start', body });
      }).catch(error => finish(error));
      if (signal?.aborted) abort();
    });
  } finally {
    // Give the SDK a chance to stop its own child process before native cleanup.
    if (transport) {
      try { transport.postMessage({ kind: 'cancel' }); } catch { /* Already exited. */ }
      setTimeout(() => transport.dispose(), 1000);
    }
  }
}
