import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { DOMParser, DOMSerializer } from 'prosemirror-model';
import { TextSelection, NodeSelection } from 'prosemirror-state';
import { history, undo, redo } from 'prosemirror-history';
import { EditorState } from 'prosemirror-state';
import { wysiwygSchema } from './wysiwyg/schema.js';
import { parseMarkdown, serializeMarkdown } from './wysiwyg/markdown.js';
import { toolbarCommands } from './wysiwyg/commands/toolbar.js';
import { selectionAlignments } from './wysiwyg/commands/alignment.js';
import { MarkdownPositionMapper } from './wysiwyg/markdown/position_mapper.js';
import { remarkReferenceBackend } from './wysiwyg/markdown/backend.js';

const source = '| 标题甲 | 标题乙 |\n| :--- | ---: |\n| 正文甲 | 正文乙 |\n| 保留甲 | 保留乙 |\n\n后续正文';
const stateFor = markdown => EditorState.create({ schema: wysiwygSchema, doc: parseMarkdown(markdown), plugins: [history()] });
function cells(doc) {
  const result = [];
  doc.descendants((node, position) => { if (['table_cell', 'table_header'].includes(node.type.name)) result.push({ node, position }); });
  return result;
}

test('table cell alignment works at a caret, preserves other cells and survives undo and reload', () => {
  for (const align of ['left', 'center', 'right', 'justify']) {
    let state = stateFor(source);
    const target = cells(state.doc)[2];
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, target.position + 2)));
    const dispatch = transaction => { state = state.apply(transaction); };
    assert.equal(toolbarCommands(wysiwygSchema)[`align_${align}`](state, dispatch), true);
    assert.equal(cells(state.doc)[2].node.attrs.align, align);
    assert.equal(cells(state.doc)[0].node.attrs.align, 'left');
    assert.equal(cells(state.doc)[3].node.attrs.align, 'right');
    assert.equal(state.doc.lastChild.attrs.textAlign, null);
    assert.deepEqual([...selectionAlignments(state)], [align]);
    assert.deepEqual(parseMarkdown(serializeMarkdown(state.doc)).toJSON(), state.doc.toJSON());
    if (align !== 'left') {
      assert.equal(undo(state, dispatch), true);
      assert.equal(cells(state.doc)[2].node.attrs.align, 'left');
      assert.equal(redo(state, dispatch), true);
      assert.equal(cells(state.doc)[2].node.attrs.align, align);
    }
  }
});

test('a range aligns only the touched cells, including the header', () => {
  let state = stateFor(source);
  const all = cells(state.doc);
  state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, all[1].position + 2, all[2].position + 3)));
  toolbarCommands(wysiwygSchema).align_center(state, transaction => { state = state.apply(transaction); });
  assert.deepEqual(cells(state.doc).map(item => item.node.attrs.align), ['left', 'center', 'center', 'right', 'left', 'right']);
  assert.deepEqual(parseMarkdown(serializeMarkdown(state.doc)).toJSON(), state.doc.toJSON());
});

test('whole-table alignment and empty cells round trip without adding visible text', () => {
  let state = stateFor('| 甲 | 乙 |\n| --- | --- |\n| | |');
  state = state.apply(state.tr.setSelection(NodeSelection.create(state.doc, 0)));
  toolbarCommands(wysiwygSchema).align_justify(state, transaction => { state = state.apply(transaction); });
  assert.ok(cells(state.doc).every(item => item.node.attrs.align === 'justify'));
  assert.equal(cells(state.doc)[2].node.firstChild.content.size, 0);
  assert.deepEqual(parseMarkdown(serializeMarkdown(state.doc)).toJSON(), state.doc.toJSON());
});

test('mixed table and paragraph selection reports mixed alignment and aligns both', () => {
  let state = stateFor(source);
  state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, cells(state.doc)[0].position + 2, state.doc.content.size - 1)));
  assert.deepEqual([...selectionAlignments(state)].sort(), ['left', 'right']);
  toolbarCommands(wysiwygSchema).align_center(state, transaction => { state = state.apply(transaction); });
  assert.ok(cells(state.doc).every(item => item.node.attrs.align === 'center'));
  assert.equal(state.doc.lastChild.attrs.textAlign, 'center');
  assert.deepEqual(parseMarkdown(serializeMarkdown(state.doc)).toJSON(), state.doc.toJSON());
});

test('per-cell metadata preserves subsequent cell and paragraph source positions', () => {
  const markdown = source.replace('正文甲', '正文甲<!-- infinite-editor:align=center -->');
  const doc = parseMarkdown(markdown);
  const mapper = new MarkdownPositionMapper(remarkReferenceBackend.parse(markdown), doc, markdown);
  for (const text of ['正文甲', '正文乙', '保留甲', '后续正文']) {
    let position;
    doc.descendants((node, pos) => { if (node.isText && node.text === text) position = pos; });
    assert.equal(mapper.sourceToProseMirror(markdown.indexOf(text)), position);
  }
  assert.equal(doc.textContent.includes('infinite-editor'), false);
});

test('DOM copy and paste retains cell alignment, including GFM align attributes', () => {
  const dom = new JSDOM('<!doctype html><div id="content"></div>');
  const document = dom.window.document;
  const content = document.getElementById('content');
  let doc = parseMarkdown(source.replace('正文甲', '正文甲<!-- infinite-editor:align=justify -->'));
  content.append(DOMSerializer.fromSchema(wysiwygSchema).serializeFragment(doc.content, { document }));
  assert.equal(content.querySelector('td').style.textAlign, 'justify');
  const pasted = DOMParser.fromSchema(wysiwygSchema).parse(content);
  assert.deepEqual(cells(pasted).map(item => item.node.toJSON()), cells(doc).map(item => item.node.toJSON()));
  const reloaded = parseMarkdown(serializeMarkdown(pasted));
  assert.deepEqual(cells(reloaded).map(item => item.node.toJSON()), cells(pasted).map(item => item.node.toJSON()));
  assert.equal(reloaded.textContent, pasted.textContent);
  content.innerHTML = '<table><tr><th align="center">标题</th></tr><tr><td align="right">正文</td></tr></table>';
  doc = DOMParser.fromSchema(wysiwygSchema).parse(content);
  assert.deepEqual(cells(doc).map(item => item.node.attrs.align), ['center', 'right']);
  dom.window.close();
});
