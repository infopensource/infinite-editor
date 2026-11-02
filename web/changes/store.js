const KEY = Symbol.for('infinite-editor.change-store.v1');
const uuid = () => [...crypto.getRandomValues(new Uint8Array(16))].map(n => n.toString(16).padStart(2, '0')).join('');
const error = message => { throw new Error(message); };
export class ChangeStore {
  constructor() { this.records = new Map(); this.listeners = new Set(); this.documentRevision = null; this.active = null; this.open = false; this.hunk = 0; }
  notify() {
    if (this.scheduled) return; this.scheduled = true;
    queueMicrotask(() => { this.scheduled = false; for (const fn of this.listeners) fn(); });
  }
  sync(snapshot, mapping = null) {
    if (!snapshot) return;
    if (this.documentRevision !== snapshot.documentRevision) { this.records.clear(); this.active = null; this.open = false; this.documentRevision = snapshot.documentRevision; }
    this.snapshot = snapshot;
    for (const record of this.records.values()) {
      if (record.id === this.applying) continue;
      if (snapshot.markdown === record.beforeSource) { record.phase = 'before'; record.locations = record.edits.map(e => ({ from: e.from, to: e.to })); }
      else if (snapshot.markdown === record.afterSource) { record.phase = 'after'; record.locations = record.afterRanges.map(e => ({ ...e })); }
      else {
        const current = record.locations.map((range, i) => {
          if (!range) return null;
          const from = mapping ? mapping.mapPos(range.from, 1) : range.from, to = mapping ? mapping.mapPos(range.to, -1) : range.to;
          const expected = record.phase === 'after' ? record.edits[i].insert : record.edits[i].before;
          return from <= to && snapshot.markdown.slice(from, to) === expected ? { from, to } : null;
        });
        const inverse = record.locations.map((range, i) => {
          if (!range || !mapping) return null;
          const from = mapping.mapPos(range.from, -1), to = mapping.mapPos(range.to, 1);
          const expected = record.phase === 'after' ? record.edits[i].before : record.edits[i].insert;
          return from <= to && snapshot.markdown.slice(from, to) === expected ? { from, to } : null;
        });
        if (inverse.every(Boolean) && !current.every(Boolean)) { record.locations = inverse; record.phase = record.phase === 'after' ? 'before' : 'after'; }
        else record.locations = current;
      }
      if (record.status === 'pending' && snapshot.editRevision !== record.baseRevision) record.status = 'stale';
    }
    this.notify();
  }
  record(snapshot, spec) {
    if (!snapshot || typeof snapshot.markdown !== 'string' || typeof spec.summary !== 'string' || spec.summary.length > 500 || !Array.isArray(spec.edits) || !spec.edits.length || spec.edits.length > 32) error('修改记录无效');
    const current = this.onSnapshot?.(); if (current) this.sync(current);
    if (!this.snapshot || this.documentRevision !== snapshot.documentRevision) this.sync(snapshot);
    if (this.snapshot.markdown !== snapshot.markdown || this.snapshot.editRevision !== snapshot.editRevision) error('文档快照已改变');
    const edits = spec.edits.map(e => ({ from: e.from, to: e.to, before: e.before, insert: e.insert, line: e.line || snapshot.markdown.slice(0, e.from).split('\n').length }));
    let end = -1, delta = 0, afterSource = snapshot.markdown, size = 0;
    for (const edit of edits) {
      if (!Number.isInteger(edit.from) || !Number.isInteger(edit.to) || edit.from <= end || edit.from < 0 || edit.to < edit.from || edit.to > snapshot.markdown.length || typeof edit.before !== 'string' || typeof edit.insert !== 'string' || snapshot.markdown.slice(edit.from, edit.to) !== edit.before || (size += edit.before.length + edit.insert.length) > 100000) error('修改范围无效'); end = edit.to;
    }
    for (const edit of [...edits].reverse()) afterSource = afterSource.slice(0, edit.from) + edit.insert + afterSource.slice(edit.to);
    const afterRanges = edits.map(edit => { const from = edit.from + delta; delta += edit.insert.length - (edit.to - edit.from); return { from, to: from + edit.insert.length }; });
    const id = spec.id || uuid(); if (!/^[a-f0-9]{32}$/.test(id) || this.records.has(id)) error('修改记录标识无效');
    const record = { id, owner: spec.owner || 'editor', generation: spec.generation ?? null, scope: spec.scope || 'document', document: spec.document || '当前文档', documentRevision: snapshot.documentRevision, baseRevision: snapshot.editRevision, summary: spec.summary, risks: structuredClone(spec.risks || []), edits, beforeSource: snapshot.markdown, afterSource, afterRanges, locations: edits.map(e => ({ from: e.from, to: e.to })), phase: 'before', status: 'pending', createdAt: Date.now() };
    this.records.set(id, record); if (!this.open || !this.active) { this.active = id; this.hunk = 0; }
    let total = [...this.records.values()].reduce((sum, item) => sum + item.beforeSource.length + item.afterSource.length, 0);
    for (const item of this.records.values()) {
      if (this.records.size <= 32 && total <= 8_000_000) break;
      if (item.id !== id) { this.records.delete(item.id); total -= item.beforeSource.length + item.afterSource.length; }
    }
    this.notify(); return id;
  }
  get(id) { const item = this.records.get(id); if (!item) return null; const { beforeSource, afterSource, afterRanges, ...info } = item; return structuredClone({ ...info, status: item.status === 'applied' && item.phase === 'before' ? 'undone' : item.status }); }
  list(owner) { return [...this.records.values()].filter(item => !owner || item.owner === owner).map(item => this.get(item.id)); }
  applied(id, automatic = false) {
    const record = this.records.get(id); if (!record) return;
    record.status = 'applied'; record.automatic = automatic; record.phase = 'after'; record.locations = record.afterRanges.map(e => ({ ...e })); if (!this.open || !this.active) { this.active = id; this.hunk = 0; } this.notify();
  }
  discard(id) { const record = this.records.get(id); if (record) { record.status = 'discarded'; this.notify(); } }
  invalidate(owner) { for (const item of this.records.values()) if ((!owner || item.owner === owner) && item.status === 'pending') item.status = 'stale'; this.notify(); }
  show(id, hunk = 0) { if (!this.records.has(id)) error('修改记录已失效'); this.active = id; this.hunk = Math.max(0, Math.min(hunk, this.records.get(id).edits.length - 1)); this.open = true; this.reveal = (this.reveal || 0) + 1; this.notify(); return { id, visible: true }; }
  hide() { this.open = false; this.notify(); }
  markers() { const item = this.records.get(this.active); return item && !['discarded', 'stale'].includes(item.status) ? item.locations.flatMap((range, index) => range ? [{ ...range, index, id: item.id, kind: item.phase === 'after' ? 'add' : 'remove' }] : []) : []; }
  revert(id) {
    const record = this.records.get(id), snapshot = this.snapshot;
    if (!record || record.status !== 'applied' || record.phase !== 'after' || record.locations.some(range => !range) || !this.onApply) error('这组修改已改变，不能单独撤销');
    const edits = record.locations.map((range, index) => {
      if (snapshot.markdown.slice(range.from, range.to) !== record.edits[index].insert) error('修改范围已改变');
      return { ...range, insert: record.edits[index].before };
    });
    const result = this.onApply(snapshot, edits); if (!result?.ok) error(result?.error || '撤销失败');
    // For nonoverlapping later edits the whole snapshot may differ; anchor this
    // inverse exactly, without replacing unrelated content or rewriting history.
    let delta = 0; record.phase = 'before'; record.locations = edits.map((edit, index) => { const from = edit.from + delta; delta += edit.insert.length - (edit.to - edit.from); return { from, to: from + record.edits[index].before.length }; }); this.notify(); return result;
  }
}
export function documentChanges(target = globalThis) { return target[KEY] ??= new ChangeStore(); }
