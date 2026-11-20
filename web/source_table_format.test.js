import assert from 'node:assert/strict';
import test from 'node:test';
import { history, redo, undo } from '@codemirror/commands';
import { markdown } from '@codemirror/lang-markdown';
import { EditorState } from '@codemirror/state';
import { GFM } from '@lezer/markdown';
import { sourceTableFormat } from './source_table_format.js';
import { createPipeTableConverter } from './wysiwyg/markdown/table_source.js';

const editor = (doc, converter = createPipeTableConverter) => EditorState.create({
  doc,
  extensions: [markdown({ extensions: GFM }), history(), sourceTableFormat(converter)],
});

test('simplifying an HTML table rewrites it within the source edit and preserves undo and redo', () => {
  const extra = '<p>Second paragraph</p>';
  const html = '<table><tr><th><p>Header</p></th></tr><tr><td><p>First[^1]</p>' + extra + '</td></tr></table>';
  const original = '*Before*\n\n' + html + '\n\nAfter\n\n[^1]: Endnote.';
  const expected = '*Before*\n\n| Header |\n| --- |\n| First[^1] |\n\nAfter\n\n[^1]: Endnote.';
  let state = editor(original);
  const from = original.indexOf(extra);
  const caret = original.indexOf('First') + 2;
  state = state.update({
    changes: { from, to: from + extra.length },
    selection: { anchor: caret },
    userEvent: 'delete.backward',
  }).state;
  assert.equal(state.doc.toString(), expected);
  assert.equal(state.selection.main.head, expected.indexOf('First') + 2);

  const dispatch = transaction => { state = transaction.state; };
  assert.equal(undo({ state, dispatch }), true);
  assert.equal(state.doc.toString(), original);
  assert.equal(redo({ state, dispatch }), true);
  assert.equal(state.doc.toString(), expected);
});

test('source converts complete compatible tables when pasted or closed', () => {
  const body = '<table><tr><th>A</th></tr><tr><td>B</td></tr>';
  const closing = '</table>';
  const expected = '| A |\n| --- |\n| B |';
  const paste = editor('').update({ changes: { from: 0, insert: body + closing }, userEvent: 'input.paste' });
  assert.equal(paste.newDoc.toString(), expected);
  const complete = editor(body).update({ changes: { from: body.length, insert: closing }, userEvent: 'input.type' });
  assert.equal(complete.newDoc.toString(), expected);
});

test('source preserves unsupported HTML and leaves example tables in fenced code intact', () => {
  for (const source of [
    '<table><caption>Caption</caption><tr><td>A</td></tr></table>',
    '<table id="important"><tr><td>A</td></tr></table>',
    '<table><tr><td>A</td><td colspan="2">B</td></tr></table>',
    '<table><tr><td><p>A</p><p>B</p></td></tr></table>',
    '<table><tr><td><sup data-footnote-reference="missing">[missing]</sup></td></tr></table>',
    '<table><tr><td>A</tr></table>',
    '```html\n<table><tr><td>A</td></tr></table>\n```',
  ]) {
    const transaction = editor('').update({ changes: { from: 0, insert: source }, userEvent: 'input.paste' });
    assert.equal(transaction.newDoc.toString(), source);
  }
});

test('typing outside HTML tables does not invoke the converter', () => {
  const doc = '<table><tr><td>A</td></tr></table>\n\nPlain paragraph';
  const state = editor(doc, () => assert.fail('An unrelated edit attempted to convert a table'));
  const transaction = state.update({ changes: { from: doc.length, insert: '.' }, userEvent: 'input.type' });
  assert.equal(transaction.newDoc.toString(), doc + '.');
});

test('candidate tables that stay complex do not request the full document for notes', () => {
  const converter = createPipeTableConverter(() => assert.fail('Complex table unnecessarily requested a note lookup'));
  assert.equal(converter('<table><tr><td><p>A[^1]</p><p>B</p></td></tr></table>'), null);
});
