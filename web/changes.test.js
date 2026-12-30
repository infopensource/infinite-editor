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

function appliedChange(h, from, to, insert) {
  const snapshot = h.snapshot(), before = snapshot.markdown.slice(from, to);
  const id = h.changes.record(snapshot, { owner: 'test.plugin', summary: '测试修改', edits: [{ from, to, before, insert }] });
  h.changes.applying = id;
  h.apply([{ from, to, insert }]);
  h.changes.applying = null;
  h.changes.applied(id);
  return id;
}

test('multi-change rollback reverses overlapping selected turns in one transaction', () => {
  const h = harness(), original = h.snapshot().markdown;
  const first = appliedChange(h, 3, 7, '新文');
  const second = appliedChange(h, 3, 5, '最终正文');
  assert.equal(h.changes.get(first).locations[0], null);
  const revision = h.snapshot().editRevision;
  const result = h.changes.revertMany([first, second]);
  assert.equal(result.undone, 2);
  assert.equal(h.snapshot().editRevision, revision + 1);
  assert.equal(h.snapshot().markdown, original);
  assert.equal(h.changes.get(first).status, 'undone');
  assert.equal(h.changes.get(second).status, 'undone');
});

test('multi-change rollback preserves unrelated user typing and rejects any overlapping conflict atomically', () => {
  const h = harness();
  const a = appliedChange(h, 0, 2, '序');
  const b = appliedChange(h, h.snapshot().markdown.length - 2, h.snapshot().markdown.length, '尾声');
  h.apply([{ from: 2, to: 2, insert: '用户自己的内容\n' }]);
  h.changes.revertMany([a, b]);
  assert.equal(h.snapshot().markdown, '前言\n用户自己的内容\n原始正文\n结尾');

  const c = harness();
  const first = appliedChange(c, 0, 2, '序');
  const second = appliedChange(c, c.snapshot().markdown.length - 2, c.snapshot().markdown.length, '尾声');
  c.apply([{ from: 0, to: 1, insert: '手工修改' }]);
  const before = c.snapshot();
  assert.throws(() => c.changes.revertMany([first, second]), /冲突|改变/);
  assert.deepEqual(c.snapshot(), before);
  assert.equal(c.changes.get(second).status, 'applied');
});

test('net-zero changes and already undone records do not create spurious edits', () => {
  const h = harness(), original = h.snapshot().markdown;
  const first = appliedChange(h, 3, 7, '新文');
  const second = appliedChange(h, 3, 5, '原始正文');
  const revision = h.snapshot().editRevision;
  const result = h.changes.revertMany([first, second]);
  assert.equal(result.changed, false);
  assert.equal(h.snapshot().markdown, original);
  assert.equal(h.snapshot().editRevision, revision);
  assert.equal(h.changes.get(first).status, 'undone');
  assert.equal(h.changes.get(second).status, 'undone');
});

test('expired, wrong-document and failed application leave all requested edits unchanged', () => {
  const h = harness(), id = appliedChange(h, 3, 7, '新文'), before = h.snapshot();
  assert.throws(() => h.changes.revertMany([id, '0'.repeat(32)]), /失效/);
  assert.deepEqual(h.snapshot(), before);
  assert.throws(() => h.changes.revertMany([id], { apply: () => ({ ok: false, error: '文档已切换' }) }), /切换/);
  assert.equal(h.changes.get(id).status, 'applied');
  assert.deepEqual(h.snapshot(), before);
  h.changes.sync({ documentRevision: 2, editRevision: 0, markdown: '另一文档' });
  assert.throws(() => h.changes.revertMany([id]), /失效/);
});

test('rollback handles UTF-16 emoji boundaries and conflicting edits at deleted text anchors', () => {
  const h = harness();
  const first = appliedChange(h, 0, 0, '😀');
  const second = appliedChange(h, h.snapshot().markdown.length - 2, h.snapshot().markdown.length, '尾');
  h.changes.revertMany([first, second]);
  assert.equal(h.snapshot().markdown, base().markdown);
  const d = harness();
  const deleted = appliedChange(d, 3, 7, '');
  d.apply([{ from: 3, to: 3, insert: '用户在删除处输入' }]);
  const before = d.snapshot();
  assert.throws(() => d.changes.revertMany([deleted]), /改变|冲突/);
  assert.deepEqual(d.snapshot(), before);
});
