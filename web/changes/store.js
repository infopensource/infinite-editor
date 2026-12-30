import { ChangeSet } from '@codemirror/state';
const KEY = Symbol.for('infinite-editor.change-store.v1');
const uuid = () => [...crypto.getRandomValues(new Uint8Array(16))].map(n => n.toString(16).padStart(2, '0')).join('');
const error = message => { throw new Error(message); };
const sameDocumentSnapshot = (a, b) => !!a && !!b && a.documentRevision === b.documentRevision && a.editRevision === b.editRevision && a.markdown === b.markdown;
function mapRecord(record, snapshot, mapping) {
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
}
export class ChangeStore {
  constructor() { this.records = new Map(); this.listeners = new Set(); this.documentRevision = null; this.active = null; this.open = false; this.hunk = 0; this.applySequence = 0; }
  notify() {
    if (this.scheduled) return; this.scheduled = true;
    queueMicrotask(() => { this.scheduled = false; for (const fn of this.listeners) fn(); });
  }
  sync(snapshot, mapping = null) {
    if (!snapshot) return;
    if (this.documentRevision !== snapshot.documentRevision) { this.records.clear(); this.active = null; this.open = false; this.documentRevision = snapshot.documentRevision; }
    this.snapshot = snapshot;
    for (const record of this.records.values()) {
      if (record.id === this.applying || this.applying?.has?.(record.id)) continue;
      mapRecord(record, snapshot, mapping);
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
    record.status = 'applied'; record.appliedOrder = ++this.applySequence; record.automatic = automatic; record.phase = 'after'; record.locations = record.afterRanges.map(e => ({ ...e })); if (!this.open || !this.active) { this.active = id; this.hunk = 0; } this.notify();
  }
  discard(id) { const record = this.records.get(id); if (record) { record.status = 'discarded'; this.notify(); } }
  invalidate(owner) { for (const item of this.records.values()) if ((!owner || item.owner === owner) && item.status === 'pending') item.status = 'stale'; this.notify(); }
  show(id, hunk = 0) { if (!this.records.has(id)) error('修改记录已失效'); this.active = id; this.hunk = Math.max(0, Math.min(hunk, this.records.get(id).edits.length - 1)); this.open = true; this.reveal = (this.reveal || 0) + 1; this.notify(); return { id, visible: true }; }
  hide() { this.open = false; this.notify(); }
  markers() { const item = this.records.get(this.active); return item && !['discarded', 'stale'].includes(item.status) ? item.locations.flatMap((range, index) => range ? [{ ...range, index, id: item.id, kind: item.phase === 'after' ? 'add' : 'remove' }] : []) : []; }
  // Preflight every inverse against a virtual document, newest first. Compose
  // the inverses into one editor transaction, or make no edit on any conflict.
  planRevert(ids, snapshot = this.snapshot) {
    if (!snapshot || snapshot.documentRevision !== this.documentRevision || !Array.isArray(ids) || ids.length > 128) error('修改记录已失效，无法安全撤销');
    const selected = [...new Set(ids)].map(id => {
      const record = this.records.get(id);
      if (!record || record.documentRevision !== snapshot.documentRevision) error('部分修改记录已失效，无法安全撤销');
      return structuredClone(record);
    });
    const candidates = selected.filter(record => record.status === 'applied')
      .sort((a, b) => (b.appliedOrder || b.baseRevision) - (a.appliedOrder || a.baseRevision));
    let markdown = snapshot.markdown, combined = ChangeSet.empty(markdown.length);
    const undone = [];
    for (const record of candidates) {
      if (record.phase === 'before') continue; // Already undone in the simulated document.
      if (record.phase !== 'after' || record.locations.some(range => !range)) error('修改范围已改变或与后续编辑冲突，未撤销任何修改');
      let end = -1;
      const inverse = record.locations.map((range, index) => {
        if (!Number.isInteger(range.from) || !Number.isInteger(range.to) || range.from < 0 || range.to > markdown.length || range.from < end || range.from > range.to || markdown.slice(range.from, range.to) !== record.edits[index].insert) error('修改范围已改变，未撤销任何修改');
        end = range.to;
        return { ...range, insert: record.edits[index].before };
      });
      const step = ChangeSet.of(inverse, markdown.length);
      for (const edit of [...inverse].reverse()) markdown = markdown.slice(0, edit.from) + edit.insert + markdown.slice(edit.to);
      combined = combined.compose(step);
      for (const other of selected) {
        if (other.id !== record.id) mapRecord(other, { ...snapshot, markdown }, step);
      }
      let delta = 0;
      record.phase = 'before';
      record.locations = inverse.map(edit => {
        const from = edit.from + delta;
        delta += edit.insert.length - (edit.to - edit.from);
        return { from, to: from + edit.insert.length };
      });
      undone.push(record.id);
    }
    const edits = [];
    combined.iterChanges((from, to, _fromB, _toB, inserted) => edits.push({ from, to, insert: inserted.toString() }));
    if (edits.length > 32 || edits.some(edit => edit.insert.length > 100000)) error('本次撤销范围过大，请在修改审阅中分组撤销');
    return { edits, markdown, combined, selected, undone };
  }

  revertMany(ids, { getSnapshot = this.onSnapshot, apply = this.onApply } = {}) {
    if (!apply) error('编辑器撤销接口不可用');
    const snapshot = getSnapshot?.() || this.snapshot;
    if (!sameDocumentSnapshot(this.snapshot, snapshot)) this.sync(snapshot);
    const plan = this.planRevert(ids, snapshot);
    if (!plan.edits.length || plan.markdown === snapshot.markdown) {
      for (const record of plan.selected) if (plan.undone.includes(record.id)) {
        const current = this.records.get(record.id);
        if (current) { current.phase = 'before'; current.locations = record.locations; }
      }
      this.notify();
      return { ok: true, changed: false, undone: plan.undone.length };
    }
    this.applying = new Set(plan.undone);
    let result;
    try {
      result = apply(snapshot, plan.edits);
      if (!result?.ok) error(result?.error || '撤销失败');
      // Normal editor transactions already call sync with the composed map.
      // A host adapter may instead deliver its snapshot after the transaction.
      const after = getSnapshot?.() || this.snapshot;
      if (!after || after.markdown !== plan.markdown || after.documentRevision !== snapshot.documentRevision) error('撤销后的文档状态无法确认');
      if (!sameDocumentSnapshot(this.snapshot, after)) this.sync(after, plan.combined);
      for (const record of plan.selected) {
        if (!this.applying.has(record.id)) continue;
        const current = this.records.get(record.id);
        if (current) { current.phase = 'before'; current.locations = record.locations; }
      }
    } finally { this.applying = null; }
    this.notify();
    return { ...result, undone: plan.undone.length };
  }

  revert(id) {
    const record = this.records.get(id);
    if (!record || record.status !== 'applied' || record.phase !== 'after') error('这组修改已改变，不能单独撤销');
    return this.revertMany([id]);
  }
}
export function documentChanges(target = globalThis) { return target[KEY] ??= new ChangeStore(); }
