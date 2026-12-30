import { checkModel } from './completion.js';
import { Conversations, identifyMessages, newId, turnBounds, summarizeChanges } from './conversations.js';
import { EditorAgent } from './agent.js';
let checkingModel = false, runKey = 0, interrupted = false;
let sdk, agent, conversation = [], activity = [], busy = false, promptKey = 0, error = '', model = '', phase = '', models = '', streaming = '', thinking = '', queue = [], currentChanges = [], currentEffects = [], plan = [];
const text = (value, tone) => ({ type: 'text', text: value, ...(tone ? { tone } : {}) });
let history, visibleCount, historyPage = 0, saveError = '', editing = null, confirming = null, streamId = null, startedAt = 0, mutating = false, steerId = null, copiedId = null;
// Keep the live preview with its own thread when switching interrupts a run.
function transcript() {
  return streaming ? [...conversation, { id: streamId, role: 'assistant', content: streaming }] : conversation;
}
// Persist receipts while a turn runs, including when the window is closed
// before a final answer. The live UI still anchors them at the active turn.
function archiveTranscript() {
  const messages = transcript();
  if (!busy || (!currentChanges.length && !currentEffects.length)) return messages;
  const index = messages.findLastIndex(item => item.role === 'user');
  if (index < 0) return messages;
  return messages.map((item, i) => i === index ? {
    ...item, changeTracking: true,
    changes: [...new Set([...(item.changes || []), ...currentChanges])],
    effects: [...(item.effects || []), ...currentEffects],
  } : item);
}
async function checkpoint() {
  const messages = archiveTranscript();
  const recent = messages.slice(-16).map(item => ({ ...item, content: item.content.slice(0, 18000) }));
  const state = { conversationId: history.id, archiveRevision: history.revision, messageOffset: 0, conversation: recent, promptKey, interrupted: busy, queue, currentChanges, currentEffects, currentPlan: plan };
  while (recent.length > 1 && JSON.stringify(state).length > 60000) recent.shift();
  if (recent.length === 1 && JSON.stringify(state).length > 60000) {
    // Only trim the cache. The complete transcript and change references live
    // in the durable archive and are recovered on activation.
    const item = recent[0];
    delete item.reasoning; delete item.steps;
    while (item.content.length > 1000 && JSON.stringify(state).length > 60000) item.content = item.content.slice(0, Math.floor(item.content.length / 2));
  }
  state.messageOffset = messages.length - recent.length;
  await sdk.ui.setState(state);
}
async function remember() {
  try {
    await history.save(archiveTranscript(), queue, busy);
    saveError = '';
  } catch {
    saveError = '本机未能保存本次对话更新，请检查存储空间。';
  }
  await checkpoint();
}
const actionButton = (label, action, target, disabled = false) => ({ type: 'button', text: label, action, value: target, ...(disabled ? { disabled: true } : {}) });
const planNode = (steps, id) => ({ type: 'details', id, text: `任务计划 · ${steps.filter(step => step.status === 'completed').length}/${steps.length}`, open: true, children: steps.map(step => ({
  type: 'activity', text: (step.status === 'pending' ? '待开始 · ' : '') + step.description,
  status: step.status === 'completed' ? 'complete' : step.status === 'in_progress' ? 'running' : 'pending',
})) });
const durationLabel = ms => ms >= 60000 ? `${Math.floor(ms / 60000)} 分 ${Math.floor(ms % 60000 / 1000)} 秒` : `${Math.max(1, Math.round(ms / 1000))} 秒`;
function affectedTurn(id, action) {
  const turn = turnBounds(conversation, id);
  if (!turn) return null;
  let { start, end } = turn;
  if (action === 'delete-reply') {
    start = conversation.findIndex(item => item.id === id && item.role === 'assistant');
    if (start < 0) return null;
    end = start + 1;
  } else if (action !== 'delete') end = conversation.length;
  return summarizeChanges(conversation.slice(start, end), [...conversation.slice(0, start), ...conversation.slice(end)]);
}
function undoDescription(info) {
  if (!info) return '';
  const notes = [];
  if (info.ids.length) notes.push(`涉及 ${info.ids.length} 组正文修改记录。可选择保留修改或先撤销；撤销遇到冲突将停止整次操作。`);
  if (info.effects.length) notes.push(`另有 ${info.effects.length} 次包内文件、主题或包外文件操作，这些不能随对话自动撤销，请单独处理。`);
  if (info.unknown) notes.push('部分历史或继承的修改记录不完整，无法安全自动撤销。');
  if (queue.length) notes.push('已有待发送消息会保留，重新生成后需手动继续。');
  return notes.join(' ');
}
const canUndo = info => !!info?.ids.length && !info.unknown;
function messageNode(item) {
  const isEditing = editing?.id === item.id && !editing.queued;
  const buttons = [];
  if (item.role === 'user' || item.role === 'assistant') {
    buttons.push(actionButton(copiedId === item.id ? '已复制' : '复制', 'copy-message', item.id));
    if (item.role === 'user') buttons.push(actionButton('编辑', 'edit-message', item.id, busy));
    buttons.push(actionButton('重新生成', 'regenerate-message', item.id, busy));
    buttons.push(actionButton('创建分支', 'fork-message', item.id, busy), actionButton(item.role === 'user' ? '删除本轮' : '删除回复', 'delete-message', item.id, busy));
  }
  const children = [];
  if (isEditing) {
    const info = affectedTurn(item.id, 'regenerate');
    children.push({ type: 'textarea', id: 'edit-message', label: '编辑消息', value: item.content, rows: 4, resetKey: item.id },
      text('保存后从此处重新生成，后续对话会被替换。' + undoDescription(info), 'muted'),
      { type: 'row', children: [
        actionButton(info?.ids.length ? '保留修改并重新生成' : '保存并重新生成', 'save-edit', item.id, busy),
        ...(canUndo(info) ? [actionButton('撤销正文修改并重新生成', 'save-edit-undo', item.id, busy)] : []),
        actionButton('取消', 'cancel-edit', item.id)] });
  } else if (confirming?.id === item.id) {
    const info = affectedTurn(item.id, confirming.action);
    const deleting = confirming.action.startsWith('delete');
    const description = confirming.action === 'delete' ? '删除这一轮消息及回复？' : confirming.action === 'delete-reply' ? '删除这条回复？' : '从此处重新生成将替换后续对话。';
    children.push({ type: 'notice', text: description + undoDescription(info), children: [
      actionButton(info?.ids.length ? (deleting ? '保留修改并删除' : '保留修改并重新生成') : (deleting ? '确认删除' : '确认重新生成'), 'confirm-turn', item.id, busy),
      ...(canUndo(info) ? [actionButton(deleting ? '撤销正文修改并删除' : '撤销正文修改并重新生成', 'confirm-turn-undo', item.id, busy)] : []),
      actionButton('取消', 'cancel-turn', item.id),
    ] });
  } else if (buttons.length) children.push({ type: 'row', children: buttons });
  if (item.steps?.length && !isEditing) {
    children.unshift({ type: 'details', id: `steps-${item.id}`, text: `执行记录 · ${item.steps.length} 步${item.durationMs != null ? ' · ' + durationLabel(item.durationMs) : ''}`, open: false, children: [{ type: 'pre', text: item.steps.map(step => `${step.status === 'error' ? '失败' : '完成'} · ${step.text}${step.detail ? ' · ' + step.detail : ''}`).join('\n').slice(0, 2400) }] });
  } else if (item.durationMs != null && !isEditing) children.unshift(text('用时 ' + durationLabel(item.durationMs), 'muted'));
  if (item.plan?.length && !isEditing) children.unshift({ type: 'details', id: `plan-${item.id}`, text: `任务计划 · ${item.plan.filter(step => step.status === 'completed').length}/${item.plan.length}`, open: false, children: [{ type: 'pre', text: item.plan.map(step => `${step.status === 'completed' ? '✓' : step.status === 'in_progress' ? '→' : '○'} ${step.description}`).join('\n') }] });
  if (item.reasoning && !isEditing) children.unshift({ type: 'details', id: `reasoning-${item.id}`, text: '模型思考摘要', open: false, children: [{ type: 'pre', text: item.reasoning }] });
  return { type: 'message', id: `msg-${item.id}`, role: item.role, text: isEditing ? '' : item.content,
    ...(item.context?.token ? { attachmentContext: item.context.token } : {}), ...(children.length ? { children } : {}) };
}

async function discardRemoved(removed, remaining) {
  if (!sdk.changes?.discard) return;
  const keep = new Set(remaining.flatMap(item => item.changes || []));
  for (const id of new Set(removed.flatMap(item => item.changes || []))) {
    if (!keep.has(id)) await sdk.changes.discard(id).catch(() => {});
  }
}

function clearTurnState() {
  editing = null; confirming = null; error = ''; activity = []; thinking = ''; streaming = ''; streamId = null; currentChanges = []; currentEffects = []; plan = []; historyPage = 0;
}

async function rewriteTurn(id, value) {
  if (busy || mutating || editing?.queued) return;
  const turn = turnBounds(conversation, id);
  if (!turn) return;
  const prompt = value == null ? turn.request.content : value.trim();
  if (!prompt || prompt.length > 12000) throw new Error('请输入 1–12000 字符的消息');
  const removed = conversation.slice(turn.start);
  const prefix = conversation.slice(0, turn.start);
  // Retain the request and its still-valid attachment grant, but remove all
  // model replies and pending proposals from the replaced portion.
  const { changes, effects, inheritedChanges, ...request } = turn.request;
  mutating = true;
  try {
    conversation = [...prefix, { ...request, content: prompt }];
    clearTurnState();
    agent.restore(prefix);
    await discardRemoved(removed, prefix);
  } finally { mutating = false; }
  await send(prompt, true, false, request.context || null, false);
}

async function deleteTurn(id, onlyReply = false) {
  if (busy || mutating) return;
  const index = conversation.findIndex(item => item.id === id && item.role === 'assistant');
  const turn = onlyReply ? (index < 0 ? null : { start: index, end: index + 1 }) : turnBounds(conversation, id);
  if (!turn) return;
  mutating = true;
  try {
    const removed = conversation.slice(turn.start, turn.end);
    conversation = [...conversation.slice(0, turn.start), ...conversation.slice(turn.end)];
    clearTurnState();
    agent.restore(conversation);
    await discardRemoved(removed, conversation);
    await remember(); await render();
  } finally { mutating = false; }
}

async function copyText(value) {
  try { await navigator.clipboard.writeText(value); }
  catch {
    const control = document.createElement('textarea');
    control.value = value; control.style.position = 'fixed'; control.style.opacity = '0';
    document.body.append(control); const previous = document.activeElement; control.select();
    try { if (!document.execCommand('copy')) throw new Error('无法复制消息'); }
    finally { control.remove(); previous?.focus?.(); }
  }
  await sdk.ui.notify('已复制消息');
}

async function render() {
  const editable = sdk.context.access === 'propose', planning = sdk.context.mode === 'plan';
  const end = conversation.length - historyPage;
  const liveLog = busy || ((activity.length || thinking) && !conversation.at(-1)?.steps);
  const start = Math.max(0, end - (liveLog && !historyPage ? 8 : 16));
  let visible = conversation.slice(start, end).map(item => ({ ...item }));
  const budget = Math.max(0, 85000 - streaming.length - thinking.length - queue.reduce((n, item) => n + item.value.length, 0) - activity.reduce((size, item) => size + item.text.length + (item.detail?.length || 0), 0) - 4000);
  while (visible.length > 1 && visible.reduce((size, item) => size + item.content.length + (item.steps?.length ? 2400 : 0) + (item.reasoning?.length || 0) + (item.plan?.length ? 1400 : 0), 0) > budget) visible.shift();
  if (visible.length === 1) visible[0].content = budget ? visible[0].content.slice(-budget) : '';
  visibleCount = visible.length;
  const changeNodes = ids => [...new Set(ids || [])].slice(-4).map(id => ({ type: 'changes', id: `change-${id}`, value: id }));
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
          { type: 'button', text: checkingModel ? '正在测试…' : '测试模型回复（可能计费）', action: 'models' },
        ] },
      ] : []),
      ...visible.flatMap(item => [messageNode(item), ...changeNodes(item.changes)]),
      ...(!historyPage && busy && plan.length ? [planNode(plan, `live-plan-${runKey}`)] : []),
      ...(!historyPage && liveLog ? [{ type: 'details', id: `execution-${runKey}`, text: busy ? `${phase || '正在处理…'} · ${activity.length} 个步骤` : `执行记录 · ${activity.length} 个步骤`, open: false, children: [
        ...(thinking ? [{ type: 'details', id: `thinking-${runKey}`, text: '模型提供的思考摘要', open: true, children: [{ type: 'pre', text: thinking }] }] : []),
        ...activity.map(item => ({ type: 'stack', children: [{ type: 'activity', text: item.text, status: item.status }, ...(item.detail ? [text(item.detail, 'muted')] : [])] })),
        ...(busy ? [{ type: 'activity', text: phase || '正在思考…', status: 'running' }] : []),
      ] }] : []),
      ...(streaming ? [{ type: 'message', id: 'live-answer', role: 'assistant', text: streaming }] : []),
      ...(!historyPage && currentChanges.length ? changeNodes(currentChanges) : []),
      ...(queue.length ? [{ type: 'details', id: 'queued-messages', text: `待发送 · ${queue.length} 条`, open: true, children: [
        ...queue.map(item => ({ type: 'message', id: `queued-${item.id}`, role: 'user', text: editing?.queued && editing.id === item.id ? '' : item.value,
          ...(item.context?.token ? { attachmentContext: item.context.token } : {}),
          children: editing?.queued && editing.id === item.id ? [
            { type: 'textarea', id: 'edit-queued', label: '编辑待发送消息', value: item.value, rows: 3, resetKey: item.id },
            { type: 'row', children: [actionButton('保存', 'save-queued', item.id), actionButton('取消', 'cancel-edit', item.id)] },
          ] : [{ type: 'row', children: [actionButton('编辑', 'edit-queued', item.id), actionButton('移至队首', 'promote-queued', item.id), actionButton(busy ? '停止当前并发送' : '立即发送', 'steer-queued', item.id), actionButton('删除', 'delete-queued', item.id)] }],
        })),
        { type: 'button', text: '清空待发送', action: 'clear-queue' },
        ...(!busy ? [{ type: 'button', text: '继续待发送', action: 'continue-queue' }] : []),
      ] }] : []),
      ...(error ? [{ type: 'notice', tone: 'error', label: '这次请求未完成', text: error, children: [{ type: 'button', text: '重试', action: 'retry' }] }] : []),
      ...(models ? [{ type: 'details', text: '连接检查', children: [text(models, 'muted')] }] : []),
    ] },
    { type: 'composer', children: [
      { type: 'textarea', id: 'prompt', value: '', resetKey: String(promptKey), label: '消息', placeholder: editable ? '描述你想完成的修改…' : planning ? '描述需要制定计划的任务…' : '向文档提问…', rows: 2 },
      { type: 'row', children: [
        text(model || '选择模型', 'muted'),
        { type: 'button', text: busy ? '加入队列' : '发送', action: 'send', disabled: queue.length >= 3 || (!!editing && !editing.queued), shortcut: 'enter' },
      ] },
    ] },
  ] });
}
async function send(value, retry = false, queued = false, context = null, resumeQueue = true) {
  if (mutating) return;
  historyPage = 0;
  if (!value?.trim() && context?.attachments?.length) value = '请分析这些附件。';
  if (!value?.trim()) return;
  if (busy) { if (queue.length >= 3 || JSON.stringify(queue).length + value.length > 18004) { error = '待发送内容过长，请先清理队列'; await render(); return; } queue.push({ id: newId(), value, context }); promptKey++; await remember(); await render(); return; }
  error = ''; streaming = ''; streamId = newId(); thinking = ''; activity = []; currentChanges = []; currentEffects = []; plan = []; confirming = null; interrupted = false; startedAt = Date.now(); busy = true; phase = '正在理解任务…'; runKey++; if (!retry && !queued) promptKey++;
  if (!retry) conversation.push({ id: newId(), role: 'user', content: value, changeTracking: true, ...(context ? { context } : {}) });
  await remember(); await render();
  try {
    if (steerId) throw new Error('已停止请求');
    const answer = await agent.run(value, async update => {
      if (update.kind === 'request') {
        phase = '正在思考…';
        if (streaming) {
          conversation = transcript();
          streaming = ''; streamId = newId();
          await remember();
        }
      } else if (update.kind === 'text' || update.kind === 'draft') {
        streaming = update.content.slice(0, 60000);
        phase = update.kind === 'draft' ? '正在生成文档草稿…' : '正在回复…';
        await checkpoint();
      }
      else if (update.kind === 'reasoning') { thinking = update.content.slice(-8000); }
      else if (update.kind === 'plan') { plan = update.steps; await checkpoint(); }
      else if (update.kind === 'planning') { phase = update.name === 'propose_edits' ? '正在生成修改建议…' : '正在准备使用工具…'; }
      else {
        if (update.changeSet && !currentChanges.includes(update.changeSet)) { currentChanges.push(update.changeSet); await remember(); }
        if (update.effect) { currentEffects.push(update.effect); await remember(); }
        const label = { update_plan: '更新任务计划', apply_paper_theme: '应用纸张主题', propose_cover: '生成封面', read_document: '读取文档', read_selection: '读取选区', get_outline: '查看文档大纲', propose_edits: '生成修改建议', web_search: '联网搜索', list_files: '浏览文件夹', read_file: '读取文件', write_file: '写入包外文件', list_package_files: '浏览包内文件', read_package_file: '读取包内文件', write_package_file: '写入包内文件', delete_package_file: '删除包内文件' }[update.name] || '执行文档工具';
        if (update.kind === 'start') { phase = label; activity.push({ id: update.id, text: label, status: 'running' }); }
        else {
          const item = [...activity].reverse().find(item => item.id === update.id);
          if (item && update.kind === 'detail') item.detail = update.detail.slice(0, 240);
          else if (item) { if (update.detail) item.detail = update.detail.slice(0, 240); item.status = update.error ? 'error' : 'complete'; item.text = update.error ? `${label} · ${update.error.slice(0, 200)}` : `${label} · 完成`; }
        }
      }
      await render();
    }, context);
    conversation.push({ id: newId(), role: 'assistant', content: answer, changes: currentChanges.slice(), effects: currentEffects.slice(), changeTracking: true, durationMs: Date.now() - startedAt, steps: activity.slice(-32), ...(plan.length ? { plan } : {}), ...(thinking ? { reasoning: thinking } : {}) });
    currentChanges = []; currentEffects = [];
    streaming = '';
    await sdk.ui.notify('本轮完成');
  } catch (cause) {
    conversation = transcript();
    streaming = '';
    if (interrupted) { await sdk.ui.notify(steerId ? '本轮任务已停止，正在发送新请求' : '文档已更新，本轮任务已停止'); }
    else error = cause.message || '任务失败，请检查连接后重试。';
  } finally {
    if ((error || interrupted) && (currentChanges.length || currentEffects.length || plan.length)) {
      const request = [...conversation].reverse().find(item => item.role === 'user');
      if (request) {
        request.changes = [...new Set([...(request.changes || []), ...currentChanges])];
        request.effects = [...(request.effects || []), ...currentEffects];
        request.changeTracking = true;
        if (plan.length) request.plan = plan;
      }
      currentChanges = []; currentEffects = [];
    }
    busy = false; phase = ''; await remember(); await render();
    if (steerId) {
      const index = queue.findIndex(item => item.id === steerId); steerId = null;
      if (index >= 0) { const [next] = queue.splice(index, 1); editing = null; agent.restore(conversation); await send(next.value, false, true, next.context); }
    } else if (resumeQueue && queue.length && !error && !interrupted && !editing?.queued) {
      const next = queue.shift(); await send(next.value, false, true, next.context);
    }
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
  const stale = !!saved?.conversationId && ((Number.isSafeInteger(saved.archiveRevision) && saved.archiveRevision < history.revision) || cachedLength < conversation.length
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
  conversation = identifyMessages(conversation);
  historyPage = 0;
  agent.restore(conversation);
  promptKey = Number.isSafeInteger(saved?.promptKey) ? saved.promptKey : 0;
  if ((stale ? undefined : saved?.interrupted) ?? history.record?.interrupted) {
    const request = [...conversation].reverse().find(item => item.role === 'user');
    if (request && !stale) {
      request.changes = [...new Set([...(request.changes || []), ...(saved?.currentChanges || [])])];
      if (!request.effects?.length && saved?.currentEffects?.length) request.effects = saved.currentEffects;
    }
    conversation.push({ id: newId(), role: 'system', content: '任务已停止。', ...(!stale && Array.isArray(saved?.currentPlan) && saved.currentPlan.length ? { plan: saved.currentPlan } : {}) });
  }
  busy = false; error = ''; activity = []; phase = ''; models = ''; streaming = ''; thinking = ''; runKey = 0; currentChanges = []; currentEffects = []; editing = null; confirming = null; streamId = null; mutating = false; steerId = null; copiedId = null; plan = [];
  const savedQueue = (stale ? undefined : saved?.queue) ?? history.record?.queue;
  queue = Array.isArray(savedQueue) ? savedQueue.map(item => typeof item === 'string' ? { value: item, context: null } : item).filter(item => typeof item?.value === 'string' && item.value.length <= 12000).slice(0, 3).map(item => ({ ...item, id: /^[a-f0-9]{32}$/.test(item.id || '') ? item.id : newId() })) : [];
  model = String((await sdk.settings.get()).model || '');
  sdk.commands.registerCommand('open', render);
  sdk.ui.onAction('older', async () => {
    if (historyPage + visibleCount >= conversation.length) return;
    historyPage += visibleCount;
    await render();
  });
  sdk.ui.onAction('latest', async () => { historyPage = 0; await render(); });
  sdk.ui.onAction('send', ({ values, context }) => send(values.prompt, false, false, context));
  sdk.ui.onAction('clear-queue', async () => { queue = []; if (editing?.queued) editing = null; await remember(); await render(); });
  sdk.ui.onAction('continue-queue', async () => { if (!busy && queue.length) { const item = queue.shift(); await send(item.value, false, true, item.context); } });
  sdk.ui.onAction('retry', async () => {
    const last = [...conversation].reverse().find(item => item.role === 'user');
    if (!last || busy || mutating) return;
    const info = affectedTurn(last.id, 'regenerate');
    if (info?.ids.length || info?.effects.length || info?.unknown) { confirming = { action: 'regenerate', id: last.id }; editing = null; await render(); }
    else await rewriteTurn(last.id);
  });
  sdk.ui.onAction('copy-message', async ({ target }) => {
    const item = conversation.find(message => message.id === target);
    if (!item) return;
    await copyText(item.content); copiedId = target; await render();
  });
  sdk.ui.onAction('edit-message', async ({ target }) => {
    if (busy || !conversation.some(item => item.id === target && item.role === 'user')) return;
    editing = { id: target }; confirming = null; await render();
  });
  sdk.ui.onAction('cancel-edit', async () => { editing = null; await render(); });
  sdk.ui.onAction('save-edit', ({ target, values }) => {
    if (!busy && editing?.id === target && !editing.queued) return rewriteTurn(target, values['edit-message'] || '');
  });
  sdk.ui.onAction('regenerate-message', async ({ target }) => {
    if (busy) return;
    const turn = turnBounds(conversation, target);
    if (!turn) return;
    const info = affectedTurn(target, 'regenerate');
    if (turn.end === conversation.length && !info.ids.length && !info.effects.length && !info.unknown) return rewriteTurn(target);
    confirming = { action: 'regenerate', id: target }; editing = null; await render();
  });
  sdk.ui.onAction('delete-message', async ({ target }) => {
    if (busy || !turnBounds(conversation, target)) return;
    confirming = { action: conversation.find(item => item.id === target)?.role === 'assistant' ? 'delete-reply' : 'delete', id: target }; editing = null; await render();
  });
  sdk.ui.onAction('cancel-turn', async () => { confirming = null; await render(); });
  sdk.ui.onAction('confirm-turn', ({ target }) => {
    if (busy || confirming?.id !== target) return;
    return confirming.action.startsWith('delete') ? deleteTurn(target, confirming.action === 'delete-reply') : rewriteTurn(target);
  });
  sdk.ui.onAction('fork-message', async ({ target }) => {
    if (busy) return;
    const index = conversation.findIndex(item => item.id === target);
    if (index < 0) return;
    const id = await history.manage('fork', history.id, '', conversation.slice(0, index + 1));
    await render();
    return { switchConversation: id };
  });
  sdk.ui.onAction('edit-queued', async ({ target }) => {
    if (!queue.some(item => item.id === target)) return;
    editing = { id: target, queued: true }; confirming = null; await render();
  });
  sdk.ui.onAction('save-queued', async ({ target, values }) => {
    const item = queue.find(item => item.id === target), value = values['edit-queued']?.trim();
    if (!item || editing?.id !== target || !editing.queued || !value) return;
    if (queue.reduce((total, entry) => total + (entry === item ? value.length : entry.value.length), 0) > 18000) throw new Error('待发送内容过长');
    item.value = value; editing = null; await remember(); await render();
  });
  sdk.ui.onAction('delete-queued', async ({ target }) => {
    queue = queue.filter(item => item.id !== target);
    if (editing?.id === target) editing = null;
    await remember(); await render();
  });
  sdk.ui.onAction('steer-queued', async ({ target }) => {
    const index = queue.findIndex(item => item.id === target);
    if (index < 0 || mutating) return;
    if (busy) {
      steerId = target; interrupted = true; editing = null; agent.cancel();
      await render();
    } else {
      const [next] = queue.splice(index, 1); editing = null;
      await send(next.value, false, true, next.context);
    }
  });
  sdk.ui.onAction('promote-queued', async ({ target }) => {
    const index = queue.findIndex(item => item.id === target);
    if (index < 0) return;
    queue.unshift(...queue.splice(index, 1)); await remember(); await render();
  });
  sdk.ui.onAction('outline', () => send('请先读取授权范围的文档，梳理结构与主要观点，并指出可以改进的地方。'));
  sdk.ui.onAction('improve', () => send(sdk.context.access === 'propose' ? '请读取授权范围的文档，精简冗余表达，保留原意和格式，提出修改供我审阅。' : '请读取授权范围的文档，检查逻辑和表述问题，给出建议。'));
  sdk.ui.onAction('models', async () => {
    if (checkingModel) return;
    checkingModel = true;
    models = '';
    try {
      model = String((await sdk.settings.get()).model || '').trim();
      await render();
      await checkModel(sdk, model);
      models = `${model} 已返回完整文本回复。此测试未调用文档工具。`;
    } catch (cause) {
      models = `${model} 测试失败 · ${cause.message}`;
    } finally {
      checkingModel = false;
    }
    await sdk.ui.notify(models);
    await render();
  });
  sdk.events.on('document.changed', async () => {
    steerId = null; agent.invalidate(); if (busy) interrupted = true;
    // Editing invalidates tool context, not the visible conversation or draft.
    if (!busy) { await sdk.ui.notify('文档已更新，下次请求将读取最新内容'); await render(); }
  });
  await remember(); await render();
  return { conversations: {
    id: history.id,
    get options() { return history.options; },
    search: (query, archived) => history.search(query, archived),
    changeInfo(id) {
      if (busy || mutating) throw new Error('请先停止当前任务');
      const messages = id === history.id ? conversation : history.archive().threads[id]?.messages;
      if (!messages) throw new Error('会话不存在');
      return summarizeChanges(messages);
    },
    rollbackPlan(action, payload) {
      if (busy || mutating) throw new Error('请先停止当前任务');
      const { target, values } = payload;
      let operation;
      if (action === 'save-edit-undo') {
        if (editing?.id !== target || editing.queued) throw new Error('编辑状态已改变');
        const prompt = values?.['edit-message']?.trim();
        if (!prompt || prompt.length > 12000) throw new Error('请输入 1–12000 字符的消息');
        operation = 'regenerate';
      } else if (action === 'confirm-turn-undo' && confirming?.id === target) operation = confirming.action;
      else throw new Error('撤销确认已失效');
      const info = affectedTurn(target, operation);
      if (!canUndo(info)) throw new Error('此处没有完整、可撤销的正文修改记录');
      return info;
    },

    async manage(action, id, value) {
      if (busy || mutating) throw new Error('请先停止当前任务');
      return history.manage(action, id, value);
    },
    // Save the full preview once before switching, without writing the
    // entire local archive on every streaming delta.
    async beforeSwitch() {
      if (streaming || currentChanges.length || currentEffects.length) { await history.save(archiveTranscript(), queue, true); await checkpoint(); }
    },
  } };
}
export function deactivate() { agent?.reset(); }
