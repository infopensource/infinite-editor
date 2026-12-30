// Attachment grants and change contents remain in host memory. Only opaque
// change IDs and descriptions are retained for safe user-initiated rollback.
export const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, '0')).join('');
export function identifyMessages(messages) {
  const seen = new Set();
  return messages.map(item => {
    const id = /^[a-f0-9]{32}$/.test(item.id || '') && !seen.has(item.id) ? item.id : newId();
    seen.add(id);
    return { ...item, id };
  });
}
export function turnBounds(messages, id) {
  const index = messages.findIndex(item => item.id === id);
  if (index < 0) return null;
  let start = index;
  while (start >= 0 && messages[start].role !== 'user') start--;
  if (start < 0) return null;
  let end = start + 1;
  while (end < messages.length && messages[end].role !== 'user') end++;
  return { start, end, request: messages[start] };
}
const titleFor = record => record.title || record.messages.find(item => item.role === 'user')?.content.trim().replace(/\s+/g, ' ').slice(0, 48) || '新会话';
const durableMessage = ({ id, role, content, durationMs, steps, reasoning, plan, changes, effects, changeTracking, inheritedChanges }) => ({
  id, role, content,
  ...(Array.isArray(changes) && changes.length ? { changes: [...new Set(changes)].filter(id => /^[a-f0-9]{32}$/.test(id)).slice(0, 32) } : {}),
  ...(Array.isArray(effects) && effects.length ? { effects: effects.slice(0, 32).map(({ kind, path }) => ({ kind, path })) } : {}),
  ...(changeTracking ? { changeTracking: true } : {}),
  ...(inheritedChanges ? { inheritedChanges: true } : {}),
  ...(Number.isFinite(durationMs) ? { durationMs } : {}),
  ...(Array.isArray(plan) ? { plan: plan.slice(0, 8).map(({ description, status }) => ({ description, status })) } : {}),
  ...(typeof reasoning === 'string' && reasoning ? { reasoning: reasoning.slice(-8000) } : {}),
  ...(Array.isArray(steps) ? { steps: steps.slice(-32).map(({ text, status, detail }) => ({ text, status, ...(detail ? { detail } : {}) })) } : {}),
});

export function summarizeChanges(removed, remaining = []) {
  const keep = new Set(remaining.flatMap(item => item.changes || []));
  const ids = [...new Set(removed.flatMap(item => item.changes || []))].filter(id => !keep.has(id));
  const effects = removed.flatMap(item => item.effects || []);
  // Older archives did not retain all change IDs or file-write receipts.
  // Known missing references must never be treated as an empty rollback.
  const unknown = removed.some(item => item.inheritedChanges || (!item.changeTracking &&
    item.steps?.some(step => /生成修改建议|生成封面|应用纸张主题|写入包外文件|写入包内文件|删除包内文件/.test(step.text || '') && step.status === 'complete')));
  return { ids, effects, unknown };
}
function forkMessage(item) {
  const { changes, effects, ...entry } = durableMessage(item);
  return { ...entry, ...(changes?.length || effects?.length || item.inheritedChanges ? { inheritedChanges: true } : {}) };
}

export class Conversations {
  constructor(storage, requestedId) {
    this.storage = storage;
    const archive = this.archive();
    this.id = requestedId || archive.active || newId();
    this.record = archive.threads[this.id];
    this.revision = this.record?.revision || 0;
    this.options = [];
    this.updateOptions(archive.threads);
  }

  archive() {
    const value = this.storage.get('conversations', {});
    return { active: value.active, threads: value.threads || {} };
  }

  updateOptions(threads) {
    this.options = Object.entries(threads)
      .sort(([, a], [, b]) => Number(!!b.pinned) - Number(!!a.pinned) || b.updated - a.updated)
      .map(([id, record]) => ({
        id, title: titleFor(record), pinned: !!record.pinned, archived: !!record.archived, updated: record.updated,
      }));
    if (!this.options.some(item => item.id === this.id)) this.options.unshift({ id: this.id, title: '新会话' });
  }

  async commit(archive) {
    await this.storage.update('conversations', archive);
    this.updateOptions(archive.threads);
  }

  async save(messages, queue, interrupted) {
    const archive = this.archive();
    const existing = archive.threads[this.id] || {};
    const revision = Math.max(this.revision, existing.revision || 0) + 1;
    archive.threads[this.id] = {
      ...existing, messages: messages.map(durableMessage),
      queue: queue.filter(item => !item.context?.token).map(({ id, value }) => ({ id, value })),
      interrupted, updated: Date.now(), revision,
    };
    archive.active = this.id;
    await this.commit(archive);
    this.revision = revision;
    this.record = archive.threads[this.id];
  }

  async manage(action, id, value, messages = null) {
    const archive = this.archive();
    const record = archive.threads[id];
    if (!record) throw new Error('会话不存在');
    if (action === 'rename') {
      const name = value?.trim();
      if (!name || name.length > 80) throw new Error('会话名称须为 1–80 字符');
      record.title = name;
    } else if (action === 'pin') {
      record.pinned = !record.pinned;
    } else if (action === 'archive') {
      record.archived = !record.archived;
    } else if (action === 'delete') {
      delete archive.threads[id];
      if (archive.active === id) archive.active = undefined;
    } else if (action === 'fork') {
      const nextId = newId();
      archive.threads[nextId] = {
        title: titleFor(record).slice(0, 70) + ' · 分支',
        messages: identifyMessages((messages || record.messages).map(forkMessage)),
        queue: [], interrupted: false, updated: Date.now(), revision: 1,
      };
      await this.commit(archive);
      return nextId;
    } else throw new Error('未知会话操作');
    await this.commit(archive);
    return null;
  }

  search(query = '', includeArchived = false) {
    const needle = query.trim().toLowerCase();
    const { threads } = this.archive();
    return this.options.filter(option => (includeArchived || !option.archived)
      && (!needle || option.title.toLowerCase().includes(needle) || threads[option.id]?.messages.some(message => message.content.toLowerCase().includes(needle))));
  }
}
