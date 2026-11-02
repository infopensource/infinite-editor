import test from 'node:test';
import assert from 'node:assert/strict';
import { ChangeSet } from '@codemirror/state';
import { ChangeStore } from './changes/store.js';
const base = () => ({ documentRevision: 1, editRevision: 0, markdown: '前言\n原始正文\n结尾' });
function harness() {
  const changes = new ChangeStore(); let snapshot = base(); changes.sync(snapshot);
  const apply = edits => { const map = ChangeSet.of(edits, snapshot.markdown.length); let text = snapshot.markdown; for (const edit of [...edits].reverse()) text = text.slice(0, edit.from) + edit.insert + text.slice(edit.to); snapshot = { ...snapshot, editRevision: snapshot.editRevision + 1, markdown: text }; changes.sync(snapshot, map); return { ok: true }; };
  changes.onApply = (_snapshot, edits) => apply(edits);
  const record = () => changes.record(snapshot, { owner: 'test.plugin', summary: '精简正文', edits: [{ from: 3, to: 7, before: '原始正文', insert: '新文' }] });
  return { changes, apply, record, snapshot: () => snapshot };
}
test('editor change records map through unrelated typing, revert only their own hunk and follow native undo/redo', () => {
  const h = harness(), id = h.record();
  h.changes.applying = id; h.apply([{ from: 3, to: 7, insert: '新文' }]); h.changes.applying = null; h.changes.applied(id, true);
  h.apply([{ from: 0, to: 0, insert: '后来输入\n' }]);
  assert.equal(h.changes.get(id).locations[0].from, 8);
  const beforeRevert = h.snapshot(); h.changes.revert(id);
  assert.equal(h.snapshot().markdown, '后来输入\n前言\n原始正文\n结尾'); assert.equal(h.changes.get(id).status, 'undone');
  h.apply([{ from: 8, to: 12, insert: '新文' }]); assert.equal(h.snapshot().markdown, beforeRevert.markdown); assert.equal(h.changes.get(id).status, 'applied');
  h.apply([{ from: 8, to: 10, insert: '原始正文' }]); assert.equal(h.changes.get(id).status, 'undone');
});
test('overlapping edits disable per-change revert without losing the original diff; document switches release records', () => {
  const h = harness(), id = h.record(); h.changes.applying = id; h.apply([{ from: 3, to: 7, insert: '新文' }]); h.changes.applying = null; h.changes.applied(id);
  h.apply([{ from: 3, to: 4, insert: '用户改写' }]); assert.equal(h.changes.get(id).locations[0], null); assert.throws(() => h.changes.revert(id), /改变/); assert.equal(h.changes.get(id).edits[0].before, '原始正文');
  h.changes.sync({ documentRevision: 2, editRevision: 0, markdown: '另一份文档' }); assert.deepEqual(h.changes.list(), []); assert.equal(h.changes.active, null);
});
test('pending records go stale on external edits, closed views retain records and unsafe snapshots cannot be registered', () => {
  const h = harness(), id = h.record(); h.changes.show(id); h.changes.hide(); assert.equal(h.changes.open, false); assert.equal(h.changes.list().length, 1);
  h.apply([{ from: 0, to: 0, insert: 'x' }]); assert.equal(h.changes.get(id).status, 'stale');
  assert.throws(() => h.changes.record(base(), { summary: '旧快照', edits: [{ from: 0, to: 2, before: '前言', insert: 'x' }] }), /改变/);
  assert.throws(() => h.changes.record(h.snapshot(), { summary: '不匹配', edits: [{ from: 0, to: 1, before: '假', insert: 'x' }] }), /范围/);
});
