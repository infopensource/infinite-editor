import test from 'node:test';
import assert from 'node:assert/strict';
import { EditorState, TextSelection, Selection } from 'prosemirror-state';
import { history, undo, redo } from 'prosemirror-history';
import { parseMarkdown, serializeMarkdown } from './wysiwyg/markdown.js';
import { tableCommand, moveTable, tableTab } from './wysiwyg/tables/commands.js';
import { readTable, TableSelection, rectangle } from './wysiwyg/tables/state.js';
import { setTextAlignment } from './wysiwyg/commands/alignment.js';
import { selectedVisibleText } from './selection_text.js';
import { MarkdownPositionMapper } from './wysiwyg/markdown/position_mapper.js';
import { remarkReferenceBackend } from './wysiwyg/markdown/backend.js';

const markdown = '前面的段落\n\n| 标题甲 | 标题乙 | 标题丙 |\n| --- | --- | --- |\n| **甲** | 乙 | 丙 |\n| 丁 | 戊 | 己 |\n| 庚 | 辛 | 壬 |\n\n后面的段落';
function context(state) { let result; state.doc.forEach((node, pos) => { if (node.type.name === 'table' && !result) result = readTable(node, pos); }); return result; }
function session() {
  let state = EditorState.create({ doc: parseMarkdown(markdown), plugins: [history()] });
  const dispatch = transaction => { state = state.apply(transaction); };
  return { get state() { return state; }, dispatch, select(indices) { const model = context(state); dispatch(state.tr.setSelection(new TableSelection(state.doc, model.pos, indices.map(index => model.cells[index].pos)))); }, run(name, value) { return tableCommand(name, value)(state, dispatch); } };
}
function roundTrip(state) { assert.deepEqual(parseMarkdown(serializeMarkdown(state.doc)).toJSON(), state.doc.toJSON()); }

test('disjoint selection formats and clears only selected cells and round trips through history', () => {
  const editor = session(); editor.select([3, 8]);
  setTextAlignment('center')(editor.state, editor.dispatch);
  assert.deepEqual(context(editor.state).cells.map(item => item.align), [null, null, null, 'center', null, null, null, null, 'center', null, null, null]);
  assert.equal(selectedVisibleText(editor.state), '甲\n己');
  const copied = editor.state.selection.content().content.firstChild;
  assert.equal(copied.textContent, '甲己');
  roundTrip(editor.state);
  const selection = Selection.fromJSON(editor.state.doc, editor.state.selection.toJSON()); assert.ok(selection.eq(editor.state.selection));
  editor.run('clear');
  assert.equal(context(editor.state).cells[3].text, ''); assert.equal(context(editor.state).cells[4].text, '乙'); assert.equal(context(editor.state).cells[8].text, '');
  undo(editor.state, editor.dispatch); assert.equal(context(editor.state).cells[3].text, '甲'); redo(editor.state, editor.dispatch); assert.equal(context(editor.state).cells[3].text, '');
});

test('short rows and invalid span hints preserve text in an editable rectangular grid', () => {
  for (const source of ['| 甲 | 乙 |\n| --- | --- |\n| 丙 |', '| 甲<!-- infinite-editor:cell=9;2;0;top;none --> | 乙 |\n| --- | --- |\n| 丙 | 丁 |']) {
    const doc = parseMarkdown(source), model = readTable(doc.firstChild);
    assert.equal(model.cells.length, 4);
    assert.ok(doc.textContent.includes('丙'));
    assert.ok(parseMarkdown(serializeMarkdown(doc)).eq(doc));
  }
});

test('merge retains rich marks; split, header, width and cell formatting persist in Markdown', () => {
  const editor = session(); const model = context(editor.state);
  editor.dispatch(editor.state.tr.setSelection(new TableSelection(editor.state.doc, model.pos, rectangle(model, model.cells[3], model.cells[7]).map(item => item.pos))));
  assert.equal(editor.run('merge'), true);
  let merged = context(editor.state).cells.find(item => item.r === 1 && item.c === 0);
  assert.equal(merged.rs, 2); assert.equal(merged.cs, 2); assert.equal(merged.content.firstChild.marks[0].type.name, 'strong');
  roundTrip(editor.state);
  editor.run('fill', '#eeddff'); editor.run('valign', 'middle'); editor.run('header', false); editor.run('banded', true); editor.run('borders', 'outer'); editor.run('resize', { boundary: 0, delta: 6 });
  roundTrip(editor.state);
  const source = serializeMarkdown(editor.state.doc), mapper = new MarkdownPositionMapper(remarkReferenceBackend.parse(source), editor.state.doc, source);
  let end; editor.state.doc.descendants((node, pos) => { if (node.isText && node.text === '后面的段落') end = pos; });
  assert.equal(mapper.sourceToProseMirror(source.indexOf('后面的段落')), end);
  assert.equal(editor.run('split'), true); assert.equal(context(editor.state).cells.length, 12); roundTrip(editor.state);
});

test('disjoint row and column deletion preserves gaps and can undo', () => {
  const editor = session(); editor.select([3, 9]); editor.run('delete-rows');
  assert.equal(context(editor.state).rows, 2); assert.ok(editor.state.doc.textContent.includes('丁')); assert.equal(editor.state.doc.textContent.includes('庚'), false);
  undo(editor.state, editor.dispatch); editor.select([3, 5]); editor.run('delete-cols');
  assert.equal(context(editor.state).cols, 1); assert.ok(editor.state.doc.textContent.includes('戊')); assert.equal(editor.state.doc.textContent.includes('己'), false); roundTrip(editor.state);
});

test('inserting through a merged range preserves spans and text', () => {
  const editor = session(); const model = context(editor.state);
  editor.dispatch(editor.state.tr.setSelection(new TableSelection(editor.state.doc, model.pos, rectangle(model, model.cells[3], model.cells[7]).map(item => item.pos)))); editor.run('merge');
  editor.run('row-after'); editor.run('col-after');
  assert.equal(context(editor.state).rows, 5); assert.equal(context(editor.state).cols, 4); assert.ok(editor.state.doc.textContent.includes('甲')); roundTrip(editor.state);
});

test('whole table movement preserves all content, marks and undo', () => {
  const editor = session(); const before = editor.state.doc; const model = context(editor.state);
  assert.equal(moveTable(editor.state, editor.dispatch, model.pos, editor.state.doc.content.size), true);
  assert.equal(editor.state.doc.lastChild.type.name, 'table');
  assert.equal(editor.state.doc.lastChild.textContent, model.node.textContent); roundTrip(editor.state);
  undo(editor.state, editor.dispatch); assert.ok(before.eq(editor.state.doc));
});

test('Tab visits visible cells, adds a final row, and deleting all rows retains document caret', () => {
  const editor = session(); const model = context(editor.state);
  editor.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, model.cells.at(-1).pos + 1)));
  tableTab(1)(editor.state, editor.dispatch); assert.equal(context(editor.state).rows, 5); assert.equal(editor.state.selection.$from.parent.type.name, 'table_cell');
  editor.select(context(editor.state).cells.map((_, index) => index)); editor.run('delete-rows');
  assert.equal(context(editor.state), undefined); assert.equal(editor.state.doc.childCount, 2);
  assert.ok(editor.state.selection instanceof TextSelection);
});
