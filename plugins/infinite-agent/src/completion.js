// Never display raw upstream errors, which can echo credentials or document text.
function checkProviderError(event) {
  if (!event?.error && event?.type !== 'error') return;
  switch (event.error?.type) {
    case 'rate_limit_error': throw new Error('模型服务请求过于频繁，请稍后重试');
    case 'overloaded_error': throw new Error('模型服务繁忙，请稍后重试或切换模型');
    case 'invalid_request_error': throw new Error('模型服务拒绝了请求，请检查模型 ID、上下文长度和工具支持');
    case 'authentication_error': throw new Error('模型服务认证失败，请检查连接密钥');
    case 'permission_error': throw new Error('当前连接无权访问此模型');
    default: throw new Error('模型服务返回错误，请检查连接或切换模型后重试');
  }
}

// Assemble complete tool calls from indexed SSE deltas. Only the completed
// result is returned to the executor; previews are passive text.
export async function complete(sdk, body, session, progress, signal) {
  signal?.throwIfAborted();
  if (!sdk.network.stream) {
    const response = await sdk.network.request('provider', '/chat/completions', 'POST', { ...body, stream: false }, session);
    checkProviderError(response);
    return response;
  }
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
    checkProviderError(event);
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
        // Some gateways start a tool with an empty input object, then
        // stream JSON fragments. Empty arguments are normalized by the agent.
        const args = part.function.arguments;
        if (typeof args === 'string') call.function.arguments += args;
        else if (typeof args !== 'object' || Array.isArray(args)) throw new Error('流式工具参数必须是文本或对象');
        else if (Object.keys(args).length) call.function.arguments += JSON.stringify(args);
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

export const isClaudeModel = model => /^(?:[\w.-]+\/)?claude-[\w.-]+$/i.test(model);
export const isClaudeRestriction = error => typeof error?.message === 'string'
  && error.message.includes('当前服务要求使用标准 Claude Code 客户端（HTTP 400）');

// Use the same transport as a conversation without sending editor state.
export async function checkModel(sdk, model) {
  if (!model) throw new Error('请先选择模型');
  const settings = await sdk.settings?.get?.();
  const engine = settings?.['execution-engine'] ?? 'auto';
  const messages = [{ role: 'user', content: 'Reply only OK.' }];
  const testClaude = async () => {
    if (!isClaudeModel(model)) throw new Error('Claude Agent 执行引擎仅支持 Claude 模型');
    if (!sdk.network.claude) throw new Error('Claude Agent 执行引擎需要安装新版桌面宿主');
    const answer = await sdk.network.claude('provider', {
      model, messages: [{ role: 'system', content: 'Reply with a short text response.' }, ...messages], tools: [],
    }, null, () => { throw new Error('连接测试不能调用文档工具'); }, () => {});
    if (typeof answer !== 'string' || !answer.trim()) throw new Error('模型未返回完整的文本回复');
  };
  if (engine === 'claude-agent') return testClaude();
  let response, received = false;
  try {
    response = await complete(sdk, { model, messages }, null, () => { received = true; });
  } catch (error) {
    if (!received && engine === 'auto' && isClaudeModel(model) && sdk.network.claude && isClaudeRestriction(error)) return testClaude();
    throw error;
  }
  const choice = response?.choices?.[0];
  if (choice?.finish_reason !== 'stop' || typeof choice.message?.content !== 'string'
    || !choice.message.content.trim() || choice.message.refusal || choice.message.tool_calls?.length) {
    throw new Error('模型未返回完整的文本回复');
  }
}
