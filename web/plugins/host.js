import { ChangeStore } from '../changes/store.js';
import { API_VERSION, fields, text, fail } from './manifest.js';
import { scopedDocument, planEdits, sameSnapshot, reviewRisks, editedMarkdown } from './document.js';
import { AttachmentStore } from './attachments.js';
import { validateTree } from './ui.js';
import { ExtensionRuntime } from './extension_runtime.js';
const token = () => [...crypto.getRandomValues(new Uint8Array(16))].map(n => n.toString(16).padStart(2, '0')).join('');
const defaultMode = panel => panel?.modes?.[0] ?? { id: 'read', title: '只读', access: 'read' };
export class PluginHost {
  constructor({ registry, editor, connections, files, packageFiles, createRuntime, storage, target = globalThis, changed = () => {} }) {
    Object.assign(this, { registry, editor, connections, files, packageFiles, createRuntime, storage, changed });
    this.states = new Map();
    this.target = target; this.extensionCommands = new Map(); this.contextKeys = new Map();
    this.createRuntime = createRuntime ?? (options => new ExtensionRuntime(options));
    this.changes = editor.changes || new ChangeStore();
    this.onChanges = () => this.changed(); this.changes.listeners.add(this.onChanges);
    registry.beforeChange = id => { this.deactivate(id); const state = this.state(id); state.viewState = null; state.conversationSessions?.clear(); state.attachments.clear(); state.approval = 'manual'; state.externalAuto = false; this.storage?.removeItem(`infinite-editor.plugin-preferences.${id}`); };
    registry.changed = () => changed();
  }
  state(id) {
    if (!this.states.has(id)) this.states.set(id, { generation: 0, status: 'inactive', mode: null, scope: 'document',
      approval: this.savedApproval(id), externalAuto: this.savedExternalAuto(id), attachments: new AttachmentStore(), sessions: new Map(), proposals: new Map(), reviews: new Map(), trees: new Map(), nativeViews: new Map(), network: new Set(), streams: new Map(), pending: 0, events: [], notice: '', callTimes: [], viewState: null });
    return this.states.get(id);
  }
  savedApproval(id) {
    try { return JSON.parse(this.storage?.getItem(`infinite-editor.plugin-preferences.${id}`) || '{}').approval === 'auto' ? 'auto' : 'manual'; } catch { return 'manual'; }
  }
  savedExternalAuto(id) {
    try { return JSON.parse(this.storage?.getItem(`infinite-editor.plugin-preferences.${id}`) || '{}').externalAuto === true; } catch { return false; }
  }
  saveApproval(id) { const { approval, externalAuto } = this.state(id); this.storage?.setItem(`infinite-editor.plugin-preferences.${id}`, JSON.stringify({ approval, externalAuto })); this.changed(); }
  setExternalAuto(id, enabled) { this.manifest(id); if (typeof enabled !== 'boolean') fail('批准设置无效'); this.state(id).externalAuto = enabled; this.saveApproval(id); }
  setApproval(id, approval) {
    this.manifest(id);
    if (!['manual', 'auto'].includes(approval)) fail('未知批准方式');
    if (approval === 'auto' && !['document.propose', 'package.write', 'files.write'].some(permission => this.registry.require(id).grants.includes(permission))) fail('插件没有可批准的写入权限');
    this.state(id).approval = approval;
    this.saveApproval(id);
  }
  stageAttachment(id, value) { this.registry.require(id, 'document.read'); const result = this.state(id).attachments.stage(value); this.changed(); return result; }
  captureAttachments(id) { this.registry.require(id, 'document.read'); const context = this.state(id).attachments.capture(); this.changed(); return context; }
  captureSendContext(id) {
    this.registry.require(id, 'document.read');
    const snapshot = this.editor.snapshot(), { anchor, head } = snapshot.selection;
    if (anchor !== head && this.state(id).attachments.pending.length < 4) this.stageAttachment(id, { name: `${(snapshot.name || '当前文档').slice(0, 160)} · 当前选区`, kind: 'text',
      text: snapshot.markdown.slice(Math.min(anchor, head), Math.min(Math.max(anchor, head), Math.min(anchor, head) + 16000)) });
    return this.state(id).attachments.pending.length ? this.captureAttachments(id) : null;
  }
  manifest(id) { const entry = this.registry.entries.get(id); if (!entry) fail('插件不存在'); return entry.package.manifest; }
  panel(id, panelId) { const panel = this.manifest(id).panels?.find(p => p.id === panelId); if (!panel) fail('侧栏不存在'); return panel; }
  mode(id) {
    const state = this.state(id), panel = this.manifest(id).panels?.find(p => p.id === state.panel);
    return panel?.modes?.find(m => m.id === state.mode) ?? defaultMode(panel);
  }
  async activate(id, dependencyPath = []) {
    if (dependencyPath.includes(id)) fail(`插件依赖循环：${[...dependencyPath, id].join(' → ')}`);
    const entry = this.registry.require(id), state = this.state(id);
    if (state.status === 'active') return;
    if (state.starting) return state.starting;
    const generation = ++state.generation;
    state.status = 'activating'; state.notice = '';
    const runtime = this.createRuntime({
      host: this, target: this.target,
      rpc: async (method, args) => this.rpc(id, generation, method, args),
      fault: () => { if (state.generation === generation) this.fault(id); },
    });
    state.runtime = runtime;
    state.starting = (async () => {
      try {
        for (const dependency of entry.package.manifest.extensionDependencies ?? []) await this.activate(dependency, [...dependencyPath, id]);
        await this.connections.load?.(entry.package.manifest);
        if (state.generation !== generation) fail('插件激活已取消');
        this.registry.require(id);
        await runtime.start(entry.package.files[entry.package.entry], { pluginId: id, apiVersion: API_VERSION,
          panel: state.panel ?? null, mode: this.mode(id).id, access: this.mode(id).access, scope: state.scope });
        if (state.generation !== generation) fail('插件激活已取消');
        state.status = 'active'; this.registry.log('激活', id);
      } catch (error) {
        if (state.generation === generation) this.fault(id);
        throw error;
      } finally { if (state.generation === generation) state.starting = null; this.changed(); }
    })();
    this.changed(); return state.starting;
  }
  deactivate(id, { clearNotice = true } = {}) {
    const state = this.states.get(id); if (!state) return;
    state.generation++; state.starting = null;
    for (const request of state.network) request.abort(); state.network.clear();
    for (const stream of state.streams.values()) { stream.wakeRead?.(); stream.wakeWrite?.(); void stream.iterator.return?.().catch(() => {}); } state.streams.clear();
    state.runtime?.dispose(); state.runtime = null; state.status = 'inactive'; state.pending = 0;
    this.changes.invalidate(id);
    state.packageSession = null; state.fileWorkspace = null; state.sessions.clear(); state.proposals.clear(); state.reviews.clear(); state.trees.clear(); state.nativeViews.clear();
    if (clearNotice) state.notice = '';
    this.changed();
  }
  fault(id) {
    this.deactivate(id); const state = this.state(id); state.status = 'faulted'; state.notice = '插件加载失败，请重试';
    this.registry.log('运行异常，已隔离', id); this.changed();
  }
  uninstall(id) {
    const manifest = this.manifest(id);
    this.registry.remove(id);
    this.storage?.removeItem(`infinite-editor.plugin-config.${id}`);
    this.storage?.removeItem(`infinite-editor.plugin-data.${id}`);
    this.storage?.removeItem(`infinite-editor.plugin-preferences.${id}`);
    this.storage?.removeItem(`infinite-editor.extension-global.${id}`);
    this.storage?.removeItem(`infinite-editor.extension-workspace.${id}`);
    this.states.delete(id);
    if (this.lastNotice?.id === id) this.lastNotice = null;
    return this.connections.forget(id, manifest);
  }
  async openPanel(id, panelId) {
    const panel = this.panel(id, panelId), state = this.state(id);
    if (state.panel !== panelId) { this.deactivate(id); state.panel = panelId; state.mode = defaultMode(panel).id; }
    await this.activate(id);
  }
  conversationHistory(id) {
    const history = this.state(id).runtime?.exports?.conversations;
    return typeof history?.id === 'string' && Array.isArray(history.options) ? history : null;
  }
  async switchConversation(id, nextId, draft = '') {
    const state = this.state(id);
    const history = this.conversationHistory(id);
    if (state.status !== 'active') fail('请等待插件加载完成');
    if (history && nextId === history.id) return draft;
    if (nextId && !history?.options.some(item => item.id === nextId)) fail('会话不存在');
    if (typeof history?.beforeSwitch === 'function') {
      const generation = state.generation;
      await history.beforeSwitch();
      if (generation !== state.generation) fail('会话已切换');
    }
    this.deactivate(id);
    if (history) {
      const sessions = state.conversationSessions ??= new Map();
      sessions.set(history.id, { viewState: state.viewState, attachments: state.attachments, draft });
      const restored = sessions.get(nextId);
      sessions.delete(nextId);
      state.viewState = restored?.viewState ?? { conversationId: nextId || token() };
      state.attachments = restored?.attachments ?? new AttachmentStore();
      draft = restored?.draft || '';
    } else {
      state.viewState = null;
      state.attachments.clear();
      draft = '';
    }
    await this.activate(id);
    return draft;
  }
  // User-facing rollback is deliberately host-only. It is not an SDK RPC
  // or a model tool, and every referenced record must belong to this plugin
  // and the currently open document.
  rollbackConversationChanges(id, info) {
    this.registry.require(id, 'document.read');
    const state = this.state(id);
    if (state.status !== 'active' || state.pending) fail('请先停止当前任务');
    if (!info || info.unknown || !Array.isArray(info.ids) || !info.ids.length || info.ids.length > 128) fail('修改记录不完整，无法安全撤销');
    const snapshot = this.editor.snapshot();
    for (const changeId of info.ids) {
      const record = this.changes.get(changeId);
      if (!record || record.owner !== id || record.documentRevision !== snapshot.documentRevision) fail('部分修改记录已失效或不属于当前文档，未撤销任何修改');
    }
    this.applying = id;
    let result;
    try {
      result = this.changes.revertMany(info.ids, {
        getSnapshot: () => this.editor.snapshot(),
        apply: (expected, edits) => this.editor.apply(expected, edits),
      });
    } finally { this.applying = null; }
    if (result.changed) {
      // We suppressed this owner's document.changed event while committing the
      // undo. Refresh its capabilities before invoking the replacement turn.
      state.sessions.clear(); state.packageSession = null; state.fileWorkspace = null;
      state.proposals.clear(); this.changes.invalidate(id);
    }
    for (const [changeId, review] of state.reviews) {
      const record = this.changes.get(changeId);
      if (record) state.reviews.set(changeId, { ...review, status: record.status });
    }
    this.changed();
    return result;
  }

  async undoConversationTurn(id, action, payload) {
    const history = this.conversationHistory(id);
    if (!history?.rollbackPlan || !['confirm-turn-undo', 'save-edit-undo'].includes(action)) fail('撤销操作不可用');
    const info = history.rollbackPlan(action, payload);
    this.rollbackConversationChanges(id, info);
    // Only mutate the transcript once every selected inverse has committed.
    return this.invoke(id, 'action', action === 'save-edit-undo' ? 'save-edit' : 'confirm-turn', payload);
  }

  async manageConversation(id, action, threadId, value, draft = '') {
    const state = this.state(id), generation = state.generation;
    const history = this.conversationHistory(id);
    if (!history?.manage || !history.options.some(item => item.id === threadId)) fail('会话不存在');
    if (state.pending) fail('请先停止当前任务');
    if (action === 'delete-undo') {
      if (!history.changeInfo) fail('撤销操作不可用');
      this.rollbackConversationChanges(id, history.changeInfo(threadId));
      action = 'delete';
    }
    const nextId = await history.manage(action, threadId, value);
    if (state.generation !== generation) fail('会话已切换');
    let restored = null;
    if (action === 'fork' && nextId) restored = await this.switchConversation(id, nextId, draft);
    else if (action === 'delete') {
      if (threadId === history.id) {
        const next = history.options.find(item => item.id !== threadId && !item.archived);
        restored = await this.switchConversation(id, next?.id || null, '');
      }
      state.conversationSessions?.delete(threadId);
    } else if (action === 'archive' && threadId === history.id && history.options.find(item => item.id === threadId)?.archived) {
      const next = history.options.find(item => item.id !== threadId && !item.archived);
      restored = await this.switchConversation(id, next?.id || null, draft);
    }
    this.changed();
    return restored;
  }
  async configureAccess(id, { mode, scope }) {
    const state = this.state(id), panel = this.panel(id, state.panel);
    if (!(panel.modes ?? [defaultMode(panel)]).some(m => m.id === mode) || !['selection', 'document'].includes(scope)) fail('未知访问模式或范围');
    if (this.mode(id).id === mode && state.scope === scope && state.status === 'active') return;
    this.deactivate(id); state.mode = mode; state.scope = scope; await this.activate(id);
  }
  async command(id, commandId, payload = null) {
    const command = this.manifest(id).commands?.find(c => c.id === commandId);
    if (!command) fail('插件未声明此命令');
    for (const permission of command.permissions ?? []) this.registry.require(id, permission);
    if (command.panel) await this.openPanel(id, command.panel); else await this.activate(id);
    return this.invoke(id, 'command', commandId, payload);
  }
  async executeCommand(command, ...args) {
    if (command === 'setContext') { this.contextKeys.set(args[0], args[1]); this.changed(); return; }
    if (command === 'workbench.action.showCommands') return this.commandPalette?.();
    if (command === 'undo' || command === 'redo') return this.target.InfiniteMarkdownEditor?.[command]?.();
    let registered = this.extensionCommands.get(command);
    if (!registered) {
      for (const [id, entry] of this.registry.entries) {
        if (!entry.enabled || !(entry.package.manifest.commands ?? []).some(item => (item.id.includes('.') ? item.id : `${id}.${item.id}`) === command)) continue;
        await this.activate(id); registered = this.extensionCommands.get(command); break;
      }
    }
    if (!registered) fail(`未知命令：${command}`);
    this.registry.require(registered.owner);
    return registered.handler(...args);
  }
  async invoke(id, kind, name, payload = null) {
    this.registry.require(id); const state = this.state(id), generation = state.generation;
    if (state.status !== 'active') fail('插件尚未激活');
    if (state.pending >= 4) fail('插件并发任务过多');
    state.pending++; this.changed();
    try { return await state.runtime.invoke(kind, name, payload); }
    finally { if (state.generation === generation) { state.pending--; this.changed(); } }
  }
  requireSession(id, sessionId, { propose = false, current = true } = {}) {
    this.registry.require(id, 'document.read'); const state = this.state(id), session = state.sessions.get(sessionId);
    if (!session || session.generation !== state.generation) fail('文档会话已失效，请重新读取');
    if (current && !sameSnapshot(session.snapshot, this.editor.snapshot())) fail('文档已改变，请重新读取');
    if (propose) {
      this.registry.require(id, 'document.propose');
      if (session.access !== 'propose' || this.mode(id).access !== 'propose') fail('当前只读模式禁止提出修改');
    }
    return session;
  }
  async runClaude(id, connection, body, session, callbacks) {
    const manifest = this.registry.require(id, 'network').package.manifest;
    const state = this.state(id), generation = state.generation;
    if (state.status !== 'active' || state.network.size >= 4) fail('插件网络会话不可用');
    if (typeof callbacks.onTool !== 'function' || typeof callbacks.onProgress !== 'function') fail('Claude Agent 回调无效');
    if (session == null && (!Array.isArray(body?.tools) || body.tools.length)) fail('无文档会话时不能使用 Claude 文档工具');
    const controller = new AbortController();
    const check = () => {
      if (controller.signal.aborted || state.generation !== generation) fail('请求已取消');
      if (session != null) this.requireSession(id, session);
    };
    check();
    state.network.add(controller);
    const abort = () => controller.abort();
    callbacks.signal?.addEventListener('abort', abort, { once: true });
    if (callbacks.signal?.aborted) abort();
    try {
      const answer = await this.connections.claude(manifest, connection, body, {
        signal: controller.signal,
        onProgress: async update => { check(); await callbacks.onProgress(update); },
        onTool: async call => { check(); if (session == null) fail('连接测试不能调用文档工具'); const result = await callbacks.onTool(call); check(); return result; },
      });
      check();
      return answer;
    } finally {
      callbacks.signal?.removeEventListener('abort', abort);
      state.network.delete(controller);
    }
  }
  async rpc(id, generation, method, args) {
    const manifest = this.registry.require(id).package.manifest, state = this.state(id);
    if (state.generation !== generation || !['active', 'activating'].includes(state.status)) fail('插件能力已撤销');
    if (typeof method !== 'string' || JSON.stringify(args).length > 600000) fail('插件请求无效或过大');
    const now = Date.now(); state.callTimes = state.callTimes.filter(time => now - time < 1000);
    if (state.callTimes.length >= 128) fail('插件调用过于频繁'); state.callTimes.push(now);
    let result;
    if (['changes.get', 'changes.list', 'changes.show', 'changes.hide', 'changes.discard'].includes(method)) {
      this.registry.require(id, 'document.read'); fields(args, method === 'changes.list' || method === 'changes.hide' ? [] : method === 'changes.show' ? ['id', 'hunk'] : ['id']);
      const own = item => item && item.owner === id && item.generation === generation && item.scope === state.scope;
      if (method === 'changes.list') result = this.changes.list(id).filter(own);
      else if (method === 'changes.hide') { if (this.changes.active && !own(this.changes.get(this.changes.active))) fail('修改记录不属于当前插件会话'); this.changes.hide(); result = null; }
      else { const item = this.changes.get(args.id); if (!own(item)) fail('修改记录不属于当前插件会话');
        if (method === 'changes.discard') { if (item.status === 'pending' && state.proposals.has(args.id)) this.discard(id, args.id); result = null; }
        else if (method === 'changes.show') { if (args.hunk != null && (!Number.isInteger(args.hunk) || args.hunk < 0 || args.hunk >= item.edits.length)) fail('修改位置无效'); result = this.changes.show(args.id, args.hunk || 0); } else result = item;
      }
    } else if (method === 'attachments.read') {
      fields(args, ['context']); this.registry.require(id, 'document.read'); result = state.attachments.read(args.context);
    } else if (method.startsWith('files.')) {
      const action = method.slice(6);
      if (!['status', 'list', 'read', 'write'].includes(action)) fail('未知文件操作');
      fields(args, action === 'status' ? [] : action === 'write' ? ['path', 'content', 'expected'] : action === 'read' ? ['path', 'offset', 'length'] : ['path']);
      this.registry.require(id, action === 'write' ? 'files.write' : 'files.read');
      if (this.connections.getConfig(manifest).settings['files-enabled'] === false) fail('文件工具已在设置中关闭');
      if (action === 'write' && this.mode(id).access !== 'propose') fail('当前只读模式禁止写入文件');
      if (!this.files) {
        if (action !== 'status') fail('文件工具需要桌面版，并在资源管理器中打开文件夹');
        result = { available: false, reason: '文件工具需要桌面版，并在资源管理器中打开文件夹' };
      } else {
        const controller = new AbortController(); state.network.add(controller);
        try {
          if (action !== 'status' && !state.fileWorkspace) fail('请先读取工作文件夹状态');
          result = await this.files({ action, ...args, workspace: state.fileWorkspace, approval: state.approval === 'auto' && state.externalAuto ? 'auto' : 'manual' }, controller.signal);
          if (action === 'status') state.fileWorkspace = result.available ? result.workspace : null;
        }
        finally { state.network.delete(controller); }
        if (controller.signal.aborted || state.generation !== generation) fail('文件操作已取消');
      }
    } else if (method.startsWith('package.')) {
      const action = method.slice(8), modifying = ['write', 'delete'].includes(action);
      if (!['status', 'list', 'read', 'write', 'delete'].includes(action)) fail('未知包内文件操作');
      fields(args, action === 'status' ? [] : action === 'list' ? ['path'] : action === 'read' ? ['path', 'encoding', 'offset', 'length'] : action === 'delete' ? ['path', 'expected'] : ['path', 'content', 'encoding', 'expected']);
      this.registry.require(id, modifying ? 'package.write' : 'package.read');
      if (action !== 'status' && state.scope !== 'document') fail('包内文件访问需要当前文档范围，不能绕过仅选区授权');
      if (modifying && (this.mode(id).access !== 'propose' || state.scope !== 'document')) fail('包内文件修改需要 Agent 模式及当前文档范围');
      if (!this.packageFiles) { if (action !== 'status') fail('包内文件通道尚未准备好'); result = { available: false }; }
      else {
        if (action !== 'status' && !state.packageSession) fail('请先读取文档包状态');
        const controller = new AbortController(); state.network.add(controller);
        try { result = await this.packageFiles({ action, ...args, package: state.packageSession, approval: state.approval }, controller.signal); }
        finally { state.network.delete(controller); }
        if (controller.signal.aborted || state.generation !== generation) fail('包内操作已取消');
        if (action === 'status') state.packageSession = result.available ? result.id : null;
      }
    } else if (method === 'document.open') {
      fields(args, ['preferSelection']); this.registry.require(id, 'document.read');
      if (state.sessions.size >= 8) state.sessions.delete(state.sessions.keys().next().value);
      const snapshot = this.editor.snapshot();
      const scope = args.preferSelection === true && snapshot.selection.anchor !== snapshot.selection.head ? 'selection' : state.scope;
      const allowed = scopedDocument(snapshot, scope), sessionId = token();
      state.sessions.set(sessionId, { snapshot, allowed, scope, access: this.mode(id).access, generation });
      result = { id: sessionId, scope, length: allowed.text.length, revision: snapshot.editRevision,
        selection: { anchor: Math.max(0, Math.min(allowed.text.length, snapshot.selection.anchor - allowed.from)),
          head: Math.max(0, Math.min(allowed.text.length, snapshot.selection.head - allowed.from)) } };
    } else if (['document.read', 'document.selection', 'document.outline'].includes(method)) {
      fields(args, method === 'document.read' ? ['session', 'offset', 'length'] : ['session']);
      const session = this.requireSession(id, args.session), source = session.allowed.text;
      if (method === 'document.read') {
        const { offset, length } = args;
        if (!Number.isInteger(offset) || offset < 0 || offset > source.length || !Number.isInteger(length) || length < 1 || length > 16000) fail('读取范围无效');
        result = { offset, total: source.length, markdown: source.slice(offset, offset + length) };
      } else if (method === 'document.selection') {
        const { snapshot, allowed } = session;
        const from = Math.max(allowed.from, Math.min(snapshot.selection.anchor, snapshot.selection.head));
        const to = Math.min(allowed.to, Math.max(snapshot.selection.anchor, snapshot.selection.head));
        result = { markdown: snapshot.markdown.slice(from, Math.min(to, from + 16000)), truncated: to - from > 16000 };
      } else result = { headings: [...source.matchAll(/^(#{1,6})[ \t]+(.+)$/gm)].slice(0, 200)
        .map(m => ({ level: m[1].length, title: m[2].slice(0, 300), offset: m.index })) };
    } else if (method === 'document.propose') {
      fields(args, ['session', 'summary', 'edits']);
      const session = this.requireSession(id, args.session, { propose: true });
      if (!text(args.summary, 500)) fail('修改摘要无效');
      const edits = planEdits(session.snapshot, session.scope, args.edits, { reviewResources: true }), proposalId = token();
      const risks = reviewRisks(session.snapshot.markdown, editedMarkdown(session.snapshot.markdown, edits));
      for (const edit of edits) edit.line = session.snapshot.markdown.slice(0, edit.from).split('\n').length;
      state.proposals.set(proposalId, { session: args.session, summary: args.summary, edits, risks, document: session.snapshot.name || '当前文档' });
      this.changes.record(session.snapshot, { id: proposalId, owner: id, generation, scope: state.scope, summary: args.summary, document: session.snapshot.name, edits, risks });
      if (state.proposals.size > 8) state.proposals.delete(state.proposals.keys().next().value);
      result = { proposalId, proposed: edits.length, applied: false, awaiting_user_review: true };
      if (state.approval === 'auto' && !risks.length) {
        this.approve(id, proposalId, { automatic: true });
        const renewed = state.sessions.get(args.session);
        result = { proposalId, proposed: edits.length, applied: true, awaiting_user_review: false, revision: renewed.snapshot.editRevision, length: renewed.allowed.text.length };
      }
      this.changed();
    } else if (method === 'network.stream.open') {
      this.registry.require(id, 'network'); fields(args, ['connection', 'path', 'body', 'session']);
      if (state.network.size >= 4) fail('插件网络并发请求过多');
      if (args.session != null) this.requireSession(id, args.session);
      const controller = new AbortController(), streamId = token(); state.network.add(controller);
      const iterator = this.connections.stream(manifest, args, controller.signal);
      const stream = { iterator, controller, session: args.session, queue: [], bytes: 0, done: false, error: null, busy: false };
      state.streams.set(streamId, stream);
      controller.signal.addEventListener('abort', () => { stream.wakeRead?.(); stream.wakeWrite?.(); });
      void (async () => {
        try {
          for await (const event of iterator) {
            if (controller.signal.aborted || state.generation !== generation) fail('请求已取消');
            const bytes = JSON.stringify(event).length; if (bytes > 256000) fail('流式响应帧过大');
            while (stream.queue.length >= 64 || stream.bytes + bytes > 256000) {
              await new Promise(resolve => { stream.wakeWrite = resolve; });
              if (controller.signal.aborted || state.generation !== generation) fail('请求已取消');
            }
            stream.queue.push({ event, bytes }); stream.bytes += bytes; stream.wakeRead?.(); stream.wakeRead = null;
          }
        } catch (error) { stream.error = error.message || '流式请求失败'; }
        finally { stream.done = true; stream.wakeRead?.(); stream.wakeRead = null; }
      })();
      result = { stream: streamId };
    } else if (method === 'network.stream.read' || method === 'network.stream.close') {
      this.registry.require(id, 'network'); fields(args, ['stream']); const stream = state.streams.get(args.stream);
      if (!stream) fail('流式会话已失效');
      if (method === 'network.stream.close') {
        stream.controller.abort(); state.streams.delete(args.stream); state.network.delete(stream.controller); result = null;
      } else {
        if (stream.busy) fail('流式读取已经在等待'); stream.busy = true;
        try {
          if (stream.session != null) this.requireSession(id, stream.session);
          while (!stream.queue.length && !stream.done && !stream.controller.signal.aborted) await new Promise(resolve => { stream.wakeRead = resolve; });
          if (stream.controller.signal.aborted || state.generation !== generation) fail('请求已取消');
          if (stream.session != null) this.requireSession(id, stream.session);
          if (!stream.queue.length && stream.error) fail(stream.error);
          const batch = stream.queue.splice(0, 16); stream.bytes -= batch.reduce((sum, part) => sum + part.bytes, 0); stream.wakeWrite?.(); stream.wakeWrite = null;
          result = { events: batch.map(p => p.event), done: stream.done && !stream.queue.length && !stream.error };
        } finally { stream.busy = false; }
      }
    } else if (method === 'network.status') {
      this.registry.require(id, 'network');
      fields(args, ['connection']);
      if (!this.connections.declarations(manifest).some(connection => connection.id === args.connection)) fail('插件无权访问此连接');
      result = { configured: this.connections.hasKey(id, args.connection) };
    } else if (method === 'network.request') {
      this.registry.require(id, 'network');
      if (state.network.size >= 4) fail('插件网络并发请求过多');
      if (args.session != null) this.requireSession(id, args.session);
      const controller = new AbortController(); state.network.add(controller);
      try { result = await this.connections.request(manifest, args, controller.signal); }
      finally { state.network.delete(controller); }
      if (controller.signal.aborted || state.generation !== generation) fail('请求已取消');
      this.registry.require(id, 'network');
      if (args.session != null) this.requireSession(id, args.session);
    } else if (method === 'ui.render') {
      fields(args, ['panel', 'tree']); this.panel(id, args.panel);
      state.trees.set(args.panel, validateTree(args.tree)); this.changed(); result = null;
    } else if (method === 'ui.getState' || method === 'ui.setState') {
      fields(args, method === 'ui.getState' ? [] : ['value']);
      if (method === 'ui.setState') {
        if (JSON.stringify(args.value)?.length > 64000 || args.value === undefined) fail('临时界面状态超过配额或无效');
        state.viewState = structuredClone(args.value);
      }
      result = structuredClone(state.viewState);
    } else if (method === 'ui.notify') {
      fields(args, ['message']); if (!text(args.message, 1000)) fail('提示信息无效');
      state.notice = args.message; this.lastNotice = { id, message: args.message }; this.changed(); result = null;
    } else if (method === 'settings.get') {
      fields(args, []); result = this.connections.getConfig(manifest).settings;
    } else if (method === 'storage.get' || method === 'storage.set') {
      fields(args, method === 'storage.get' ? ['key'] : ['key', 'value']); this.registry.require(id, 'storage');
      if (!/^[a-zA-Z0-9._-]{1,80}$/.test(args.key)) fail('无效存储键');
      const key = `infinite-editor.plugin-data.${id}`;
      let data; try { data = JSON.parse(this.storage?.getItem(key) ?? '{}'); } catch { data = {}; }
      if (!data || typeof data !== 'object' || Array.isArray(data)) data = {};
      if (method === 'storage.get') result = Object.hasOwn(data, args.key) ? data[args.key] : null;
      else {
        Object.defineProperty(data, args.key, { value: args.value, writable: true, enumerable: true, configurable: true });
        const value = JSON.stringify(data);
        if (value.length > 64000 || Object.keys(data).length > 128) fail('插件数据超过配额');
        this.storage?.setItem(key, value); result = null;
      }
    } else fail('未知或未授权的宿主方法');
    this.registry.log('能力调用', id, method); return result;
  }
  // This entry point is host-only. It is deliberately absent from the RPC SDK.
  approve(id, proposalId, { allowResources = false, automatic = false } = {}) {
    const state = this.state(id), proposal = state.proposals.get(proposalId); if (!proposal) fail('修改建议已失效');
    if (state.status !== 'active') fail('插件尚未激活');
    const session = this.requireSession(id, proposal.session, { propose: true });
    const edits = planEdits(session.snapshot, session.scope, proposal.edits.map(e => ({ before: e.before, after: e.insert, ...(!e.before ? { at: e.from - session.allowed.from } : {}) })), { reviewResources: true });
    const risks = reviewRisks(session.snapshot.markdown, editedMarkdown(session.snapshot.markdown, edits));
    if (risks.length && allowResources !== true) fail('请先勾选本次允许新增资源，再确认应用');
    if (automatic && (state.approval !== 'auto' || risks.length)) fail('此修改需要手动授权');
    const record = { ...proposal, status: 'applied', automatic };
    let result; this.applying = automatic ? id : null; this.changes.applying = proposalId;
    try { result = this.editor.apply(session.snapshot, edits.map(({ from, to, insert }) => ({ from, to, insert }))); }
    finally { this.applying = null; this.changes.applying = null; }
    if (!result?.ok) fail(result?.error || '应用修改失败');
    this.changes.applied(proposalId, automatic);
    this.changes.sync(this.editor.snapshot());
    if (automatic) {
      const snapshot = this.editor.snapshot();
      if (session.scope === 'selection') snapshot.selection = { anchor: session.allowed.from, head: session.allowed.to + edits.reduce((n, edit) => n + edit.insert.length - (edit.to - edit.from), 0) };
      const allowed = session.scope === 'selection' ? { from: snapshot.selection.anchor, to: snapshot.selection.head, text: snapshot.markdown.slice(snapshot.selection.anchor, snapshot.selection.head) } : scopedDocument(snapshot, session.scope);
      state.sessions.clear(); state.sessions.set(proposal.session, { ...session, snapshot, allowed });
    }
    state.proposals.clear(); state.reviews.set(proposalId, record);
    if (state.reviews.size > 8) state.reviews.delete(state.reviews.keys().next().value);
    this.registry.log('确认应用', id, `${edits.length} 处；一个撤销事务`);
    state.notice = '已应用，可用 Ctrl+Z 整组撤销、Ctrl+Shift+Z 重做';
    this.event(id, 'proposal.applied', { count: edits.length, automatic }); this.changed(); return result;
  }
  discard(id, proposalId) {
    const state = this.state(id), proposal = state.proposals.get(proposalId);
    this.changes.discard(proposalId);
    if (proposal) { state.proposals.delete(proposalId); state.reviews.set(proposalId, { ...proposal, status: 'discarded' }); }
    if (state.reviews.size > 8) state.reviews.delete(state.reviews.keys().next().value);
    this.event(id, 'proposal.discarded', {}); this.changed();
  }
  event(id, name, payload) {
    const state = this.state(id); if (state.status !== 'active') return;
    void this.invoke(id, 'event', name, payload).catch(() => {});
  }
  documentChanged(metadata) {
    if (!this.editor.changes && !this.changes.applying) this.changes.sync(this.editor.snapshot());
    for (const [id, state] of this.states) {
      if (this.applying === id) continue;
      if (state.reviewDocumentRevision !== metadata.documentRevision) { state.reviews.clear(); state.reviewDocumentRevision = metadata.documentRevision; }
      state.packageSession = null; state.fileWorkspace = null; state.sessions.clear(); state.proposals.clear(); for (const request of state.network) request.abort();
      if (this.registry.entries.get(id)?.grants.includes('document.read')) this.event(id, 'document.changed', metadata);
    }
    this.changed();
  }
  dispose() { this.changes.listeners.delete(this.onChanges); for (const id of this.states.keys()) this.deactivate(id); this.states.clear(); this.connections.dispose(); }
}
