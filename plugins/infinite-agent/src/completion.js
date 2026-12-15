// Assemble complete tool calls from indexed SSE deltas. Only the completed
// result is returned to the executor; previews are passive text.
export async function complete(sdk, body, session, progress, signal) {
  signal?.throwIfAborted();
  if (!sdk.network.stream) return sdk.network.request('provider', '/chat/completions', 'POST', { ...body, stream: false }, session);
  const message = { role: 'assistant', content: '', tool_calls: [] }; let finish, full, refusal = '', updated = 0, planning = '', reasoning = '';
  let shownReasoning = '';
  const showReasoning = async () => { if (reasoning !== shownReasoning) { shownReasoning = reasoning; await progress({ kind: 'reasoning', content: reasoning }); } };
  const preview = async force => {
    if (!force && Date.now() - updated < 100) return; updated = Date.now();
    await showReasoning();
    const writing = message.tool_calls.find(call => call?.function.name === 'propose_edits');
    if (writing) {
      const match = /"after"\s*:\s*"((?:[^"\\]|\\.)*)/.exec(writing.function.arguments);
      if (match) for (let trim = 0; trim < 7 && trim <= match[1].length; trim++) {
        try { const text = JSON.parse(`"${trim ? match[1].slice(0, -trim) : match[1]}"`); if (text) await progress({ kind: 'draft', content: text }); break; } catch { /* The last escape may be incomplete. */ }
      }
    } else if (message.content) await progress({ kind: 'text', content: message.content });
  };
  await sdk.network.stream('provider', '/chat/completions', { ...body, stream: true }, session, async event => {
    const choice = event?.choices?.find(c => c.index == null || c.index === 0); if (!choice) return;
    if (choice.message) {
      reasoning = choice.message.reasoning_summary || choice.message.reasoning_content || '';
      if (typeof reasoning === 'string') { reasoning = reasoning.slice(0, 18000); await showReasoning(); } else reasoning = '';
      full = event; if (typeof choice.message.content === 'string' && choice.message.content) await progress({ kind: 'text', content: choice.message.content }); return; }
    if (choice.finish_reason) finish = choice.finish_reason;
    const delta = choice.delta; if (!delta || typeof delta !== 'object') return;
    const summary = delta.reasoning_summary ?? delta.reasoning_content;
    if (typeof summary === 'string') reasoning = (reasoning + summary).slice(0, 18000);
    if (delta.content != null) {
      if (typeof delta.content !== 'string') throw new Error('模型响应格式无效'); message.content += delta.content;
      if (message.content.length > 60000) throw new Error('本轮内容过长，请分章节生成');
    }
    if (delta.refusal) refusal += delta.refusal;
    for (const part of delta.tool_calls || []) {
      const index = part.index ?? 0;
      if (!Number.isInteger(index) || index < 0 || index > 31) throw new Error('工具调用数量或索引无效');
      const call = message.tool_calls[index] ??= { id: '', type: 'function', function: { name: '', arguments: '' } };
      if (part.type && part.type !== 'function') throw new Error('未知工具调用类型');
      if (part.id) call.id += part.id;
      if (part.function?.name) call.function.name += part.function.name;
      if (part.function?.arguments != null) {
        if (typeof part.function.arguments !== 'string') throw new Error('流式工具参数必须是文本'); call.function.arguments += part.function.arguments;
      }
      if (call.id.length > 200 || call.function.name.length > 60 || call.function.arguments.length > 120000) throw new Error('工具调用内容过大');
      if (call.function.name && planning !== call.function.name) { planning = call.function.name; await progress({ kind: 'planning', name: planning }); }
    }
    await preview(false);
  }, signal);
  if (full) return full;
  if (!finish) throw new Error('模型响应中断，已保留生成中的草稿，请重试');
  await preview(true); message.tool_calls = message.tool_calls.filter(Boolean); if (refusal) message.refusal = refusal;
  return { choices: [{ finish_reason: finish, message }] };
}
