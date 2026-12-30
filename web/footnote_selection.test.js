import assert from 'node:assert/strict';
import test from 'node:test';
import { redo, undo } from 'prosemirror-history';
import { TextSelection } from 'prosemirror-state';
import { createEditorState } from './wysiwyg/editor.js';
import { markdownFromDocument } from './wysiwyg/markdown/serializer.js';
import { paginationKey } from './wysiwyg/plugins/pagination.js';
import { selectedVisibleText } from './selection_text.js';

function fixture() {
  const markdown = '正文[^f1] 与[^f2]。\n\n删除这里\n\n[^f1]: **第一条**。\n\n[^f2]: 第二条。\n\n最后一行';
  let state = createEditorState(markdown);
  const notes = [];
  state.doc.descendants((node, pos) => {
    if (node.type.name === 'footnote_definition') {
      notes.push({ position: pos, endPosition: pos + node.nodeSize, top: notes.length * 20, page: 1, gaps: [] });
      return false;
    }
  });
  state = state.apply(state.tr.setMeta(paginationKey, { boundaries: [], notes }).setMeta('addToHistory', false));
  return { state, markdown, notes, from: state.doc.child(0).nodeSize + 1, to: state.doc.content.size - 1 };
}

test('body selections skip physically relocated footnotes in both directions', () => {
  const { state, from, to, markdown } = fixture();
  for (const [anchor, head] of [[from, to], [to, from]]) {
    const selected = state.apply(state.tr.setSelection(TextSelection.create(state.doc, anchor, head)));
    assert.equal(selected.selection.ranges.length, 2);
    assert.equal(selectedVisibleText(selected), '删除这里\n最后一行');
    assert.equal(selected.selection.content().content.textBetween(0, selected.selection.content().content.size, '\n'), '删除这里\n最后一行');
    let updated = selected.apply(selected.tr.deleteSelection());
    assert.equal(markdownFromDocument(updated.doc), '正文[^f1] 与[^f2]。\n\n&nbsp;\n\n[^f1]: **第一条**。\n\n[^f2]: 第二条。');
    assert.ok(undo(updated, transaction => { updated = updated.apply(transaction); }));
    assert.equal(markdownFromDocument(updated.doc), markdown);
    assert.ok(redo(updated, transaction => { updated = updated.apply(transaction); }));
    assert.ok(markdownFromDocument(updated.doc).includes('[^f2]: 第二条。'));
  }
});

test('typing replaces only body selection ranges and a raw destructive replacement is rejected', () => {
  const { state, from, to } = fixture();
  const selected = state.apply(state.tr.setSelection(TextSelection.create(state.doc, from, to)));
  const replaced = selected.apply(selected.tr.insertText('替换'));
  assert.equal(markdownFromDocument(replaced.doc), '正文[^f1] 与[^f2]。\n\n替换\n\n[^f1]: **第一条**。\n\n[^f2]: 第二条。');
  const rejected = selected.apply(selected.tr.delete(from, to));
  assert.equal(rejected, selected);
});

test('editing directly inside a placed footnote and editing an in-flow definition still work', () => {
  const { state, notes } = fixture();
  const pos = notes[0].position + 2;
  const selected = state.apply(state.tr.setSelection(TextSelection.create(state.doc, pos, pos + 3)));
  assert.equal(selectedVisibleText(selected), '第一条');
  assert.ok(markdownFromDocument(selected.apply(selected.tr.insertText('修改')).doc).includes('修改'));
  const inFlow = createEditorState('正文[^f1]\n\n[^f1]: 内容。');
  const result = inFlow.apply(inFlow.tr.delete(inFlow.doc.child(0).nodeSize, inFlow.doc.content.size));
  assert.equal(result.doc.childCount, 1);
});
