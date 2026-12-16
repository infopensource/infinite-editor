import { Conversations } from './conversations.js';
import { EditorAgent } from './agent.js';
let runKey = 0, interrupted = false;
let sdk, agent, conversation = [], activity = [], busy = false, promptKey = 0, error = '', model = '', phase = '', models = '', streaming = '', thinking = '', queue = [], currentChanges = [];
const text = (value, tone) => ({ type: 'text', text: value, ...(tone ? { tone } : {}) });
let history, visibleCount, historyPage = 0, saveError = '';
// Keep the live preview with its own thread when switching interrupts a run.
function transcript() {
  return streaming ? [...conversation, { role: 'assistant', content: streaming }] : conversation;
}
async function checkpoint() {
  const messages = transcript();
  const recent = messages.slice(-16).map(item => ({ ...item, content: item.content.slice(0, 18000) }));
  while (recent.length > 1 && JSON.stringify(recent).length + JSON.stringify(queue).length > 58000) recent.shift();
  await sdk.ui.setState({ conversationId: history.id, messageOffset: messages.length - recent.length, conversation: recent, promptKey, interrupted: busy, queue, currentChanges });
}
async function remember() {
  try {
    await history.save(transcript(), queue, busy);
    saveError = '';
  } catch {
    saveError = '本机未能保存本次对话更新，请检查存储空间。';
  }
  await checkpoint();
}
async function render() {
  const editable = sdk.context.access === 'propose';
  const end = conversation.length - historyPage;
  const start = Math.max(0, end - 16);
  let visible = conversation.slice(start, end).map(item => ({ ...item }));
  const budget = Math.max(0, 110000 - streaming.length - thinking.length - queue.reduce((n, item) => n + item.value.length, 0) - activity.reduce((size, item) => size + item.text.length + (item.detail?.length || 0), 0) - 4000);
  while (visible.length > 1 && visible.reduce((size, item) => size + item.content.length, 0) > budget) visible.shift();
  if (visible.length === 1) visible[0].content = budget ? visible[0].content.slice(-budget) : '';
  visibleCount = visible.length;
  const changeNodes = ids => [...new Set(ids || [])].map(id => ({ type: 'changes', id: `change-${id}`, value: id }));
  const answer = !busy && !historyPage && activity.length && visible.at(-1)?.role === 'assistant' ? visible.at(-1) : null;
  await sdk.ui.render('assistant', { type: 'conversation', children: [
    { type: 'timeline', children: [
      ...(end > visible.length ? [{ type: 'button', text: '更早的消息', action: 'older' }] : []),
      ...(historyPage ? [{ type: 'button', text: '返回最新消息', action: 'latest' }] : []),
      ...(saveError ? [{ type: 'notice', tone: 'error', text: saveError }] : []),
      ...(!conversation.length ? [
        { type: 'heading', text: '一起完成这篇文档' },
        text(editable && sdk.context.scope === 'document'
          ? '可附上学校规范或封面样例，告诉我“按附件设置论文格式并生成封面”。'
          : '提问、梳理思路，或让 Agent 帮你修改。'),
        { type: 'stack', children: [
          { type: 'button', text: '梳理结构与主要观点', action: 'outline' },
          { type: 'button', text: editable ? '精简表达，保留原意' : '检查逻辑与表述问题', action: 'improve' },
          { type: 'button', text: '检查模型连接', action: 'models' },
        ] },
      ] : []),
      ...(answer ? visible.slice(0, -1) : visible).flatMap(item => [{ type: 'message', role: item.role, text: item.content, ...(item.context?.token ? { attachmentContext: item.context.token } : {}) }, ...changeNodes(item.changes)]),
      ...(!historyPage && (busy || activity.length || thinking) ? [{ type: 'details', id: `execution-${runKey}`, text: busy ? `${phase || '正在处理…'} · ${activity.length} 个步骤` : `执行记录 · ${activity.length} 个步骤`, open: false, children: [
        ...(thinking ? [{ type: 'details', id: `thinking-${runKey}`, text: '模型提供的思考摘要', open: true, children: [{ type: 'pre', text: thinking }] }] : []),
        ...activity.map(item => ({ type: 'stack', children: [{ type: 'activity', text: item.text, status: item.status }, ...(item.detail ? [text(item.detail, 'muted')] : [])] })),
        ...(busy ? [{ type: 'activity', text: phase || '正在思考…', status: 'running' }] : []),
      ] }] : []),
      ...(answer ? [{ type: 'message', role: 'assistant', text: answer.content }, ...changeNodes(answer.changes)] : []),
      ...(streaming ? [{ type: 'message', id: 'live-answer', role: 'assistant', text: streaming }] : []),
      ...(!historyPage && !answer && currentChanges.length ? changeNodes(currentChanges) : []),
      ...(queue.length ? [{ type: 'details', id: 'queued-messages', text: `待发送 · ${queue.length} 条`, open: true, children: [
        ...queue.map(item => ({ type: 'message', role: 'user', text: item.value, ...(item.context?.token ? { attachmentContext: item.context.token } : {}) })),
        { type: 'button', text: '清空待发送', action: 'clear-queue' },
        ...(!busy ? [{ type: 'button', text: '继续待发送', action: 'continue-queue' }] : []),
      ] }] : []),
      ...(error ? [{ type: 'notice', tone: 'error', label: '这次请求未完成', text: error, children: [{ type: 'button', text: '重试', action: 'retry' }] }] : []),
      ...(models ? [{ type: 'details', text: '连接检查', children: [text(models, 'muted')] }] : []),
    ] },
    { type: 'composer', children: [
      { type: 'textarea', id: 'prompt', value: '', resetKey: String(promptKey), label: '消息', placeholder: editable ? '描述你想完成的修改…' : '向文档提问…', rows: 2 },
      { type: 'row', children: [
        text(model || '选择模型', 'muted'),
        { type: 'button', text: busy ? '加入队列' : '发送', action: 'send', disabled: queue.length >= 3, shortcut: 'enter' },
      ] },
    ] },
  ] });
}
async function send(value, retry = false, queued = false, context = null) {
  historyPage = 0;
  if (!value?.trim() && context?.attachments?.length) value = '请分析这些附件。';
  if (!value?.trim()) return;
  if (busy) { if (queue.length >= 3 || JSON.stringify(queue).length + value.length > 18004) { error = '待发送内容过长，请先清理队列'; await render(); return; } queue.push({ value, context }); promptKey++; await remember(); await render(); return; }
  error = ''; streaming = ''; thinking = ''; activity = []; currentChanges = []; interrupted = false; busy = true; phase = '正在理解任务…'; runKey++; if (!retry && !queued) promptKey++;
  if (!retry) conversation.push({ role: 'user', content: value, ...(context ? { context } : {}) });
  await remember(); await render();
  try {
    const answer = await agent.run(value, async update => {
      if (update.kind === 'request') {
        phase = '正在思考…';
        if (streaming) {
          conversation = transcript();
          streaming = '';
          await remember();
        }
      } else if (update.kind === 'text' || update.kind === 'draft') {
        streaming = update.content.slice(0, 60000);
        phase = update.kind === 'draft' ? '正在生成文档草稿…' : '正在回复…';
        await checkpoint();
      }
      else if (update.kind === 'reasoning') { thinking = update.content.slice(-8000); }
      else if (update.kind === 'planning') { phase = update.name === 'propose_edits' ? '正在生成修改建议…' : '正在准备使用工具…'; }
      else {
        if (update.changeSet && !currentChanges.includes(update.changeSet)) { currentChanges.push(update.changeSet); await remember(); }
        const label = { read_document: '读取文档', read_selection: '读取选区', get_outline: '查看文档大纲', propose_edits: '生成修改建议', web_search: '联网搜索', list_files: '浏览文件夹', read_file: '读取文件', write_file: '写入包外文件', list_package_files: '浏览包内文件', read_package_file: '读取包内文件', write_package_file: '写入包内文件', delete_package_file: '删除包内文件' }[update.name] || '执行文档工具';
        if (update.kind === 'start') { phase = label; activity.push({ id: update.id, text: label, status: 'running' }); }
        else {
          const item = [...activity].reverse().find(item => item.id === update.id);
          if (item && update.kind === 'detail') item.detail = update.detail.slice(0, 240);
          else if (item) { if (update.detail) item.detail = update.detail.slice(0, 240); item.status = update.error ? 'error' : 'complete'; item.text = update.error ? `${label} · ${update.error.slice(0, 200)}` : `${label} · 完成`; }
        }
      }
      await render();
    }, context);
    conversation.push({ role: 'assistant', content: answer, changes: currentChanges.slice(-4) });
    streaming = '';
    await sdk.ui.notify('本轮完成');
  } catch (cause) {
    conversation = transcript();
    streaming = '';
    if (interrupted) { await sdk.ui.notify('文档已更新，本轮任务已停止'); }
    else error = cause.message || '任务失败，请检查连接后重试。';
  } finally {
    if ((error || interrupted) && currentChanges.length) { const request = [...conversation].reverse().find(item => item.role === 'user'); if (request) request.changes = currentChanges.slice(-4); currentChanges = []; }
    busy = false; phase = ''; await remember(); await render();
    if (queue.length && !error && !interrupted) { const next = queue.shift(); await send(next.value, false, true, next.context); }
  }
}
export async function activate(context) {
  sdk = context.api; agent = new EditorAgent(sdk);
  const saved = await sdk.ui.getState();
  history = new Conversations(context.globalState, saved?.conversationId);
  const recent = Array.isArray(saved?.conversation) ? saved.conversation.filter(item => ['user', 'assistant', 'system'].includes(item?.role) && typeof item.content === 'string') : [];
  conversation = history.record?.messages.slice() || [];
  // A cached panel may predate a completed reply in the local archive.
  const cachedLength = (saved?.messageOffset || 0) + recent.length;
  const stale = !!saved?.conversationId && (cachedLength < conversation.length
    || (cachedLength === conversation.length && saved.interrupted && history.record?.interrupted === false));
  if (recent.length && !stale) {
    // The transient tail carries live attachment and review references. Recover
    // longer message bodies and earlier turns from the durable transcript.
    const offset = saved.messageOffset || 0;
    const tail = recent.map((item, index) => {
      const full = conversation[offset + index];
      return full?.role === item.role && full.content.startsWith(item.content) ? { ...item, content: full.content } : item;
    });
    conversation = [...conversation.slice(0, offset), ...tail];
  }
  historyPage = 0;
  agent.restore(conversation);
  promptKey = Number.isSafeInteger(saved?.promptKey) ? saved.promptKey : 0;
  if ((stale ? undefined : saved?.interrupted) ?? history.record?.interrupted) conversation.push({ role: 'system', content: '任务已停止。', changes: saved?.currentChanges || [] });
  busy = false; error = ''; activity = []; phase = ''; models = ''; streaming = ''; thinking = ''; runKey = 0; currentChanges = [];
  const savedQueue = (stale ? undefined : saved?.queue) ?? history.record?.queue;
  queue = Array.isArray(savedQueue) ? savedQueue.map(item => typeof item === 'string' ? { value: item, context: null } : item).filter(item => typeof item?.value === 'string' && item.value.length <= 12000).slice(0, 3) : [];
  model = String((await sdk.settings.get()).model || '');
  sdk.commands.registerCommand('open', render);
  sdk.ui.onAction('older', async () => {
    if (historyPage + visibleCount >= conversation.length) return;
    historyPage += visibleCount;
    await render();
  });
  sdk.ui.onAction('latest', async () => { historyPage = 0; await render(); });
  sdk.ui.onAction('send', ({ values, context }) => send(values.prompt, false, false, context));
  sdk.ui.onAction('clear-queue', async () => { queue = []; await remember(); await render(); });
  sdk.ui.onAction('continue-queue', async () => { if (!busy && queue.length) { const item = queue.shift(); await send(item.value, false, true, item.context); } });
  sdk.ui.onAction('retry', () => { const last = [...conversation].reverse().find(item => item.role === 'user'); if (last) return send(last.content, true, false, last.context); });
  sdk.ui.onAction('outline', () => send('请先读取授权范围的文档，梳理结构与主要观点，并指出可以改进的地方。'));
  sdk.ui.onAction('improve', () => send(sdk.context.access === 'propose' ? '请读取授权范围的文档，精简冗余表达，保留原意和格式，提出修改供我审阅。' : '请读取授权范围的文档，检查逻辑和表述问题，给出建议。'));
  sdk.ui.onAction('models', async () => {
    try {
      const response = await sdk.network.request('provider', '/models');
      if (!Array.isArray(response.data)) throw new Error('模型列表响应无效');
      models = `连接成功 · API 返回 ${response.data.length} 个模型。点击模型名称或顶部设置按钮，可搜索并选择全部可用模型。`;
      await sdk.ui.notify(`连接成功 · ${response.data.length} 个模型`); await render();
    } catch (cause) { await sdk.ui.notify(cause.message); }
  });
  sdk.events.on('document.changed', async () => {
    agent.invalidate(); if (busy) interrupted = true;
    // Editing invalidates tool context, not the visible conversation or draft.
    if (!busy) { await sdk.ui.notify('文档已更新，下次请求将读取最新内容'); await render(); }
  });
  await remember(); await render();
  return { conversations: {
    id: history.id,
    get options() { return history.options; },
    // Save the full preview once before switching, without writing the
    // entire local archive on every streaming delta.
    async beforeSwitch() {
      if (streaming) await history.save(transcript(), queue, true);
    },
  } };
}
export function deactivate() { agent?.reset(); }
