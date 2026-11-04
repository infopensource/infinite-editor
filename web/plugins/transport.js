export async function requestJSON({ url, method, key, body, signal, native, fetcher = globalThis.fetch }) {
  if (!key.trim() || /[\r\n]/.test(key) || key.length > 1024) throw new Error('请填写有效的 连接密钥');
  if (signal?.aborted) throw new DOMException('已停止', 'AbortError');
  if (JSON.stringify(body ?? {}).length > 600000) throw new Error('请求过大，请缩小处理范围');
  if (native) return native({ url, method, key, body: body ?? null }, signal);
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener('abort', abort, { once: true });
  const timeout = setTimeout(abort, 60000);
  try {
    const response = await fetcher(url, { method,
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: method === 'POST' ? JSON.stringify(body) : undefined,
      credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', signal: controller.signal });
    if (!response.ok) throw new Error(`API 请求失败（HTTP ${response.status}）`);
    // Do not echo server errors: proxies can reflect credentials or document text.
    if (!response.body) throw new Error('API 响应为空');
    const reader = response.body.getReader(); let size = 0, chunks = [];
    try {
      for (;;) {
        const { done, value } = await reader.read(); if (done) break;
        size += value.length;
        if (size > 2 * 1024 * 1024) throw new Error('API 响应超过大小限制');
        chunks.push(value);
      }
    } finally { await reader.cancel().catch(() => {}); }
    const bytes = new Uint8Array(size); let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
    try { return JSON.parse(new TextDecoder().decode(bytes)); } catch { throw new Error('API 返回了无效 JSON'); }
  } catch (error) {
    if (error.name === 'AbortError' || controller.signal.aborted) throw new Error(signal?.aborted ? '已停止请求' : '请求超时');
    if (error instanceof TypeError) throw new Error('网络连接失败；Web 版需要服务端允许 CORS，桌面版使用原生网络');
    throw error;
  } finally { clearTimeout(timeout); signal?.removeEventListener('abort', abort); }
}

// Streaming uses a five-minute request budget and a two-minute idle budget.
// Each received byte resets idle time; a stopped task cancels its reader/IPC.
export async function* requestEvents({ url, key, body, signal, native, fetcher = globalThis.fetch }) {
  if (!key.trim() || /[\r\n]/.test(key) || key.length > 1024) throw new Error('请配置有效的 API 密钥');
  if (signal?.aborted) throw new Error('已停止请求');
  if (JSON.stringify(body).length > 600000) throw new Error('请求过大，请缩小任务范围');
  if (native) {
    if (native.stream) { yield* native.stream({ url, method: 'POST', key, body }, signal); return; }
    yield await native({ url, method: 'POST', key, body }, signal); return;
  }
  const controller = new AbortController(), abort = () => controller.abort(); signal?.addEventListener('abort', abort, { once: true });
  let idle = setTimeout(abort, 120000); const total = setTimeout(abort, 300000); let reader;
  try {
    const response = await fetcher(url, { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Accept: 'text/event-stream' }, body: JSON.stringify(body), credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', signal: controller.signal });
    if (!response.ok) throw new Error(`API 请求失败（HTTP ${response.status}）`);
    if (!response.body) throw new Error('API 响应为空'); reader = response.body.getReader(); let size = 0;
    for (;;) {
      const { done, value } = await reader.read(); if (done) break;
      size += value.length; if (size > 2 * 1024 * 1024) throw new Error('API 响应超过大小限制');
      clearTimeout(idle); idle = setTimeout(abort, 120000); yield value;
    }
  } catch (error) {
    if (controller.signal.aborted) throw new Error(signal?.aborted ? '已停止请求' : '模型响应等待超时，请重试');
    if (error instanceof TypeError) throw new Error('无法连接 AI 服务，请检查网络和连接地址'); throw error;
  } finally { clearTimeout(idle); clearTimeout(total); signal?.removeEventListener('abort', abort); await reader?.cancel().catch(() => {}); }
}
