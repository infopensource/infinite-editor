// SSE frames are parsed before any tool arguments are evaluated. Partial JSON
// and partial tool arguments never reach document operations.
export async function* decodeEventStream(source) {
  const decoder = new TextDecoder(); let buffer = '', data = [], json = null, bytes = 0;
  const frame = value => { if (value === '[DONE]') return null; try { return JSON.parse(value); } catch { throw new Error('流式响应包含无效 JSON'); } };
  for await (const chunk of source) {
    if (chunk && typeof chunk === 'object' && !(chunk instanceof Uint8Array)) { yield chunk; continue; }
    bytes += typeof chunk === 'string' ? new TextEncoder().encode(chunk).length : chunk.length;
    if (bytes > 2 * 1024 * 1024) throw new Error('API 响应超过大小限制');
    buffer += typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
    if (json == null && buffer.trim()) json = /^[\[{]/.test(buffer.trimStart());
    if (json) continue;
    let index;
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index).replace(/\r$/, ''); buffer = buffer.slice(index + 1);
      if (!line && data.length) { const value = frame(data.join('\n')); data = []; if (value === null) return; yield value; }
      else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
    }
    if (buffer.length > 600000) throw new Error('流式响应帧超过大小限制');
  }
  buffer += decoder.decode();
  if (json) { if (buffer.trim()) yield frame(buffer); return; }
  if (buffer.startsWith('data:')) data.push(buffer.slice(5).trim());
  if (data.length) { const value = frame(data.join('\n')); if (value !== null) yield value; }
}
// Hold only a suffix that could be the start of the exact credential. This
// masks reflected secrets even when an upstream splits one across SSE deltas.
export async function* redactEvents(source, secret) {
  if (!secret) { yield* source; return; }
  const tails = new Map(), templates = new Map();
  function clean(value, path, template) {
    if (typeof value === 'string') {
      if (path.includes('/message/') || !/\/(content|text|arguments|refusal|reasoning_content|reasoning_summary)$/.test(path)) return value.split(secret).join('[redacted]');
      const joined = (tails.get(path) || '') + value; let out = joined.split(secret).join('[redacted]'), hold = 0;
      for (let n = Math.min(secret.length - 1, out.length); n > 0; n--) if (secret.startsWith(out.slice(-n))) { hold = n; break; }
      tails.set(path, hold ? out.slice(-hold) : ''); if (hold) templates.set(path, template);
      return hold ? out.slice(0, -hold) : out;
    }
    if (Array.isArray(value)) return value.map((v, i) => clean(v, `${path}/${i}`, template));
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, clean(v, `${path}/${k}`, template)]));
    return value;
  }
  const emptyStrings = value => typeof value === 'string' ? '' : Array.isArray(value) ? value.map(emptyStrings) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, emptyStrings(v)])) : value;
  for await (const event of source) yield clean(event, '', event);
  for (const [path, tail] of tails) if (tail) {
    const event = emptyStrings(templates.get(path)); const keys = path.split('/').slice(1); let target = event;
    for (const key of keys.slice(0, -1)) target = target[key]; target[keys.at(-1)] = tail;
    yield event;
  }
}
