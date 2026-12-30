import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { EditorState, TextSelection, Selection } from 'prosemirror-state';
import { history, undo, redo } from 'prosemirror-history';
import { parseMarkdown, serializeMarkdown } from './wysiwyg/markdown.js';
import { tableCommand, moveTable, tableTab } from './wysiwyg/tables/commands.js';
import { readTable, TableSelection, rectangle } from './wysiwyg/tables/state.js';
import { columnLabel } from './wysiwyg/tables/model.js';
import { setTextAlignment } from './wysiwyg/commands/alignment.js';
import { selectedVisibleText } from './selection_text.js';
import { MarkdownProjection } from './wysiwyg/markdown/projection.js';
import { MarkdownPositionMapper } from './wysiwyg/markdown/position_mapper.js';
import { remarkReferenceBackend } from './wysiwyg/markdown/backend.js';
import { wysiwygSchema } from './wysiwyg/schema.js';
import { tableEditingPlugin } from './wysiwyg/tables/plugin.js';
import { DOMParser } from 'prosemirror-model';
import { JSDOM } from 'jsdom';
import { tableMarkdown } from './table_insert.js';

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
  assert.equal(merged.rs, 2); assert.equal(merged.cs, 2); assert.equal(merged.content.firstChild.firstChild.marks[0].type.name, 'strong');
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
  editor.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, model.cells.at(-1).pos + 2)));
  tableTab(1)(editor.state, editor.dispatch); assert.equal(context(editor.state).rows, 5); assert.equal(editor.state.selection.$from.node(-1).type.name, 'table_cell');
  editor.select(context(editor.state).cells.map((_, index) => index)); editor.run('delete-rows');
  assert.equal(context(editor.state), undefined); assert.equal(editor.state.doc.childCount, 2);
  assert.ok(editor.state.selection instanceof TextSelection);
});

test('grid Markdown keeps independent cell blocks, spans, and source positions after reopening', () => {
  const source = [
    '| 普通表格 |', '| --- |', '| 纯文字 |', '',
    '<table><colgroup><col style="width:40%"><col style="width:60%"></colgroup><tbody>',
    '<tr><td rowspan="2" style="text-align:center"><p>先读第一段</p><p>A &amp; B<strong>重点说明</strong></p><ul><li><p>下一步</p></li></ul></td><td><p>同一行</p></td></tr>',
    '<tr><td><p>第二行</p></td></tr></tbody></table>',
    '', '表格之后',
  ].join('\n');
  const doc = parseMarkdown(source);
  const markdown = serializeMarkdown(doc);
  assert.match(markdown, /^\| 普通表格 \|/);
  assert.match(markdown, /\n\n\+-/);
  assert.doesNotMatch(markdown, /data-table-covered/);
  const roundTrip = parseMarkdown(markdown);
  roundTrip.check();
  assert.ok(roundTrip.eq(doc));
  const model = readTable(doc.child(1));
  assert.deepEqual(model.widths, [40, 60]);
  assert.deepEqual(model.cells[0].content.toJSON().map(node => node.type), ['paragraph', 'paragraph', 'bullet_list']);
  const mapper = new MarkdownPositionMapper(remarkReferenceBackend.parse(markdown), doc, markdown);
  for (const text of ['纯文字', '先读第一段', '重点说明', '下一步', '第二行', '表格之后']) {
    let position;
    doc.descendants((node, pos) => { if (node.isText && node.text === text) position = pos; });
    assert.equal(mapper.sourceToProseMirror(markdown.indexOf(text)), position, text);
    assert.equal(mapper.proseMirrorToSource(position), markdown.indexOf(text), text);
  }
});

test('external HTML paste keeps spans and block structure in the editor grid', () => {
  const { window } = new JSDOM('<main></main>');
  const { document } = window;
  const editor = document.querySelector('main');
  const html = '<table><tr><td rowspan="2"><p>一段</p><p>两段</p></td><td>第一行</td></tr><tr><td><ol><li>第二行</li></ol></td></tr></table>';
  editor.innerHTML = tableEditingPlugin().props.transformPastedHTML(html, { dom: editor, state: { schema: wysiwygSchema } });
  const doc = DOMParser.fromSchema(wysiwygSchema).parse(editor);
  assert.equal(doc.firstChild.attrs.header, false);
  assert.equal(doc.firstChild.child(1).firstChild.attrs.covered, true);
  const cells = readTable(doc.firstChild).cells;
  assert.equal(cells[0].rs, 2);
  assert.equal(cells[0].content.childCount, 2);
  assert.equal(cells[2].content.firstChild.type.name, 'ordered_list');
  assert.ok(parseMarkdown(serializeMarkdown(doc)).eq(doc));
  window.close();
});

test('a manual break follows its row through editing and Markdown, and keeps merges on one page', () => {
  const editor = session();
  editor.select([0]);
  assert.equal(editor.run('page-break'), false);
  editor.select([6, 7]);
  assert.equal(editor.run('page-break'), true);
  assert.deepEqual(context(editor.state).pageBreaks, [false, false, true, false]);
  const markedRow = context(editor.state).node.child(2);
  assert.equal(markedRow.type.spec.toDOM(markedRow)[1]['data-table-page-break-before'], 'true');
  assert.match(serializeMarkdown(editor.state.doc), /\| 丁<!-- infinite-editor:row-page-break=1 -->/);
  roundTrip(editor.state);
  editor.select([3, 6]);
  assert.equal(editor.run('merge'), false);
  editor.select([6]);
  assert.equal(editor.run('row-before'), true);
  assert.deepEqual(context(editor.state).pageBreaks, [false, false, false, true, false]);
  undo(editor.state, editor.dispatch);
  assert.deepEqual(context(editor.state).pageBreaks, [false, false, true, false]);
  editor.select([6]);
  assert.equal(editor.run('page-break'), true);
  assert.match(serializeMarkdown(editor.state.doc), /\| 标题甲/);
  editor.select([3, 6]);
  assert.equal(editor.run('merge'), true);
  editor.select([7]);
  assert.equal(context(editor.state).cells[7].r, 2);
  assert.equal(editor.run('page-break'), false);
});

test('complex table notes recover from legacy text and round trip with their definitions', () => {
  const source = '<table><tr><td><ol><li><strong>正文[^1]</strong> <code>[^1]</code> \\[^1] [^missing] '
    + '<sup data-footnote-reference="e2">[e2]</sup></li></ol></td></tr></table>\n\n[^1]: 原位尾注。\n\n[^e2]: 第二条。';
  const doc = parseMarkdown(source);
  const notes = [];
  doc.firstChild.descendants((node, pos) => {
    if (node.type.name === 'footnote_reference') notes.push([node.attrs.identifier, pos + 1]);
  });
  assert.deepEqual(notes.map(([id]) => id), ['1', 'e2']);
  assert.match(doc.firstChild.textContent, /\[\^1\] \\\[\^1\] \[\^missing\]/);
  const mapper = new MarkdownPositionMapper(remarkReferenceBackend.parse(source), doc, source);
  assert.equal(mapper.sourceToProseMirror(source.indexOf('[^1]')), notes[0][1]);
  const markdown = serializeMarkdown(doc);
  assert.match(markdown, /正文\[\^1\]/);
  assert.ok(parseMarkdown(markdown).eq(doc));

  const editor = session();
  const ordinary = parseMarkdown('| 标题 |\n| --- |\n| 正文[^1] |\n\n[^1]: 尾注');
  editor.dispatch(editor.state.tr.replaceWith(0, editor.state.doc.content.size, ordinary.content));
  editor.select([1]);
  assert.equal(editor.run('page-break'), true);
  const reloaded = parseMarkdown(serializeMarkdown(editor.state.doc));
  assert.match(serializeMarkdown(reloaded), /正文\[\^1\]<!-- infinite-editor:row-page-break=1 -->/);
  assert.ok(reloaded.eq(editor.state.doc));
});

test('pipe tables retain presentation and row breaks without HTML conversion', () => {
  const source = '| Head | Two |\n| :---: | ---: |\n| a\\|\\|b[^1] \\[^1] | B |\n\n[^1]: Endnote';
  const editor = session();
  const doc = parseMarkdown(source);
  editor.dispatch(editor.state.tr.replaceWith(0, editor.state.doc.content.size, doc.content));
  editor.select([2]);
  editor.run('row-after');
  assert.equal(context(editor.state).cells.find(cell => cell.r === 2 && cell.c === 0).align, 'center');
  editor.select([2]);
  editor.run('header', false);
  editor.run('resize', { boundary: 0, delta: 10 });
  editor.run('align', 'justify');
  editor.run('valign', 'middle');
  editor.run('fill', '#eeddff');
  editor.run('borders', 'outer');
  editor.run('banded');
  editor.run('page-break');
  const markdown = serializeMarkdown(editor.state.doc);
  assert.match(markdown, /^\| Head<!-- infinite-editor:table=0;outer;1;60,40 -->/);
  assert.match(markdown, /a\\\|\\\|b\[\^1\] \\\[\^1\\\]/);
  assert.match(markdown, /row-page-break=1/);
  assert.doesNotMatch(markdown, /<table[\s>]/);
  roundTrip(editor.state);

  const inserted = parseMarkdown(tableMarkdown(3, 2, false));
  assert.equal(inserted.firstChild.attrs.header, false);
  assert.equal(inserted.firstChild.childCount, 3);
  assert.match(serializeMarkdown(inserted), /^\| /);
});

test('pipe cells preserve authored padding next to table metadata', () => {
  const doc = parseMarkdown('| Header |\n| --- |\n| &#32;Text[^1] <!-- infinite-editor:row-page-break=1 --> |\n\n[^1]: Note');
  const source = serializeMarkdown(doc);
  assert.match(source, /\| &#32;Text\[\^1\]&#32;<!-- infinite-editor:row-page-break=1 -->/);
  assert.ok(parseMarkdown(source).eq(doc));
});

test('new complex tables keep typed note-shaped text literal after reloading', () => {
  const doc = parseMarkdown('<table><tr><td><p>Text</p><p>Note[^1]</p></td></tr></table>\n\n[^1]: Endnote');
  const state = EditorState.create({ doc });
  const changed = state.tr.insertText(' [^1]', 8).doc;
  const source = serializeMarkdown(changed);
  assert.match(source, /^\+-/);
  assert.match(source, /Note\[\^1\]/);
  assert.ok(parseMarkdown(source).eq(changed));
});

test('legacy table references resolve to note definitions in another cell and preserve their placement', () => {
  const source = '<table class="infinite-editor-table infinite-table-borders-all" data-table-header="false"><tbody>'
    + '<tr><td><ol><li><p>Argument.[^1] Another.[^2]</p></li></ol></td></tr>'
    + '<tr><td><p><strong>Reference List</strong></p></td></tr>'
    + '<tr><td><section data-footnote-definition="1"><span class="footnote-label">[1]</span>'
    + '<div data-footnote-content="true"><p>First title.</p></div></section>'
    + '<section data-footnote-definition="2"><span class="footnote-label">[2]</span>'
    + '<div data-footnote-content="true"><p>Second <em>title</em>.</p></div></section></td></tr></tbody></table>';
  const doc = parseMarkdown(source);
  const refs = [], definitions = [];
  doc.descendants((node, pos) => {
    if (node.type.name === 'footnote_reference') refs.push([node.attrs.identifier, pos]);
    if (node.type.name === 'footnote_definition') {
      assert.equal(doc.resolve(pos).parent.type.name, 'table_cell');
      definitions.push([node.attrs.identifier, node.textContent]);
    }
  });
  assert.deepEqual(refs.map(([id]) => id), ['1', '2']);
  assert.deepEqual(definitions, [['1', 'First title.'], ['2', 'Second title.']]);
  const mapper = new MarkdownPositionMapper(remarkReferenceBackend.parse(source), doc, source);
  assert.equal(mapper.sourceToProseMirror(source.indexOf('[^1]')), refs[0][1]);
  const saved = serializeMarkdown(doc);
  assert.match(saved, /\[\^1\]: First title\./);
  assert.ok(parseMarkdown(saved).eq(doc));
});

test('migrates editor-authored HTML to pipe or grid Markdown on source handoff', () => {
  const source = 'Keep *typing* as written.\n\n'
    + '<table class="infinite-editor-table infinite-table-borders-all" data-table-header="false" data-column-align="none">\n'
    + '<tbody><tr><td><p><strong>Introduction</strong></p></td></tr><tr><td><p>Text</p></td></tr></tbody>\n</table>'
    + '\n\n<table><tr><td>External HTML</td></tr></table>\n\n'
    + '<table class="infinite-editor-table infinite-table-borders-all" data-table-header="false"><tr><td><ol><li>List</li></ol></td></tr></table>';
  const ast = remarkReferenceBackend.parse(source);
  const doc = parseMarkdown(source);
  const markdown = new MarkdownProjection().preferMarkdownTables(doc, source, ast);
  assert.ok(markdown.startsWith('Keep *typing* as written.\n\n| **Introduction**<!-- infinite-editor:table=0;all;0; --> |'));
  assert.ok(markdown.includes('<table><tr><td>External HTML</td></tr></table>\n\n+'));
  assert.match(markdown, /\| 1\. List \|/);
  assert.ok(parseMarkdown(markdown).eq(doc));
});

test('Pandoc-style grid keeps embedded and external note targets, table styles, and source positions', () => {
  const source = readFileSync(new URL('./wysiwyg/fixtures/grid_table.md', import.meta.url), 'utf8');
  const ast = remarkReferenceBackend.parse(source);
  const doc = parseMarkdown(source);
  const table = readTable(doc.child(1));
  assert.deepEqual(doc.child(1).attrs.widths, [25, 50, 25]);
  assert.deepEqual(table.widthsMm, [26, 72, 32]);
  assert.equal(table.borderWidthPt, 0.75);
  assert.equal(table.rowHeightsMm[3], 11);
  assert.equal(table.borders, 'outer');
  assert.equal(table.banded, true);
  assert.deepEqual(table.pageBreaks, [false, true, false, false, false]);
  assert.equal(table.cells.find(cell => cell.r === 1 && cell.c === 0).cs, 2);
  assert.equal(table.cells.find(cell => cell.r === 2 && cell.c === 0).rs, 2);
  assert.equal(table.cells.find(cell => cell.r === 2 && cell.c === 1).fill, '#eeddff');
  const refs = [], definitions = [];
  doc.descendants((node, pos) => {
    if (node.type.name === 'footnote_reference') refs.push(node.attrs.identifier);
    if (node.type.name === 'footnote_definition') definitions.push([node.attrs.identifier, doc.resolve(pos).parent.type.name]);
  });
  assert.deepEqual(refs, ['inside', 'quoted', 'outside', 'inside']);
  assert.deepEqual(definitions, [['inside', 'table_cell'], ['quoted', 'blockquote'], ['outside', 'doc']]);
  assert.ok(parseMarkdown(serializeMarkdown(doc)).eq(doc));
  const mapper = new MarkdownPositionMapper(ast, doc, source);
  for (const text of ['In progress', 'Compare the evidence.', 'Summarize the counterargument.', 'A second paragraph.']) {
    const position = source.indexOf(text) + 2;
    assert.equal(mapper.proseMirrorToSource(mapper.sourceToProseMirror(position)), position);
  }
});

test('long grid rows do not widen the other rows or lose literal border characters', () => {
  const text = '中文😀 ' + 'long text '.repeat(200) + '| +---+ ␛↪↵  ';
  const doc = parseMarkdown('<table><tr><td colspan="2"><p>' + text
    + '</p><p>Second paragraph.</p></td></tr><tr><td>One</td><td>Two</td></tr></table>');
  const source = serializeMarkdown(doc);
  assert.match(source, /"fold":true/);
  assert.ok(source.split('\n').slice(1).every(line => line.length <= 135));
  assert.ok(parseMarkdown(source).eq(doc));
});

test('folded grid cells with sentinel endings, pipes, and notes round trip cleanly', () => {
  const padding = '中文测试长文本 '.repeat(8);
  const endings = [
    padding + '↪',
    padding + '↵',
    padding + '↪↪',
    padding + '↪↵',
    padding + ' ',
    padding + '\t',
    padding + '␛p',
  ];
  const rows = endings.map((value, index) =>
    `<tr><td><p>${value}</p></td><td><p>Cell ${index} [^gn]</p></td></tr>`
  ).join('');
  const html = `<table><tr><td colspan="2"><p>a | b +---+ ␛j ␛e</p><section data-footnote-definition="gn"><p>Note inside grid cell</p></section></td></tr>${rows}</table>`;
  const doc = parseMarkdown(html);
  const source = serializeMarkdown(doc);
  assert.match(source, /"fold":true/);
  const reparsed = parseMarkdown(source);
  assert.deepEqual(reparsed.toJSON(), doc.toJSON());
});

test('columnLabel generates spreadsheet-style labels beyond 26 columns', () => {
  assert.deepEqual(
    [0, 25, 26, 27, 51, 52, 701, 702, -1].map(columnLabel),
    ['A', 'Z', 'AA', 'AB', 'AZ', 'BA', 'ZZ', 'AAA', '']
  );
});
