import { MinimalWysiwygEditor } from '../../wysiwyg/editor.js';
import { paginationKey } from '../../wysiwyg/plugins/pagination.js';
import { DOMSerializer } from 'prosemirror-model';
import { TextSelection } from 'prosemirror-state';
import { wysiwygSchema } from '../../wysiwyg/schema.js';
import '../../document_renderer/index.js';

const assert = (condition, message) => { if (!condition) throw new Error(message); };
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const page = document.querySelector('.infinite-pm-page');
const surface = document.querySelector('.infinite-pm-surface');
let editor;
let pageStatus;
async function settled() {
  for (let i = 0; i < 250; i++) {
    await pause(40);
    if (page.dataset.paginationState === 'error') throw new Error('Note pagination error');
    if (page.dataset.paginationState === 'idle') { await pause(80); if (page.dataset.paginationState === 'idle') return; }
  }
  throw new Error('Note pagination did not settle');
}
async function mount(markdown) {
  editor?.destroy();
  editor = new MinimalWysiwygEditor(document.getElementById('host'), markdown, { onPageChange: status => { pageStatus = status; } });
  await settled();
}
function definition(id) { return editor.view.dom.querySelector(`[data-footnote-definition="${id}"]`); }
function checkNotes() {
  const state = paginationKey.getState(editor.state);
  const origin = editor.view.dom.getBoundingClientRect();
  for (const note of state.notes) {
    const node = editor.view.nodeDOM(note.position);
    assert(getComputedStyle(node).position === 'absolute', 'Footnote did not leave body flow');
    assert(Math.abs(node.getBoundingClientRect().top - origin.top - note.top) < 1, 'Footnote placement drifted');
  }
  return state;
}
(async () => { try {
  const source = '引用脚注[^f1]和普通注释[^plain]。\n\n[^plain]: 保持原位。\n\n后续正文。\n\n[^f1]: 页底注释 **格式**。';
  await mount(source);
  checkNotes();
  assert(getComputedStyle(definition('plain')).position !== 'absolute', 'Default endnote moved');
  assert(definition('plain').nextElementSibling.textContent.includes('后续正文'), 'Endnote order changed');
  assert(definition('f1').getBoundingClientRect().top > editor.view.dom.querySelector('p').getBoundingClientRect().bottom + 100, 'Footnote is not at the bottom');
  const note = paginationKey.getState(editor.state).notes[0];
  editor.view.dispatch(editor.state.tr.insertText('编辑', note.position + 2));
  await settled();
  assert(editor.getMarkdown().includes('[^f1]: 编辑页底注释'), 'Footnote content is not editable');
  assert(editor.getMarkdown().includes('[^plain]: 保持原位。'), 'Footnote edit changed an endnote');
  surface.style.setProperty('--document-note-default', 'footnote');
  await settled();
  assert(paginationKey.getState(editor.state).notes.length === 2, 'Default footnote setting did not reflow');
  await mount('默认脚注[^plain]，显式尾注[^e1]。\n\n[^plain]: 默认类型。\n\n[^e1]: 原位尾注。');
  assert(getComputedStyle(definition('e1')).position !== 'absolute', 'Explicit endnote ignored default override');
  surface.style.setProperty('--document-note-default', 'endnote');
  await settled();
  assert(paginationKey.getState(editor.state).notes.length === 0, 'Changing default back retained footnotes');
  await mount('第一行[^f1]。\n\n' + '后续正文中文 English。'.repeat(80) + '\n\n[^f1]: ' + '很长的脚注内容 English 👩🏽‍💻 **加粗**。'.repeat(100));
  const state = checkNotes();
  assert(state.positions.length > 2, 'Long footnote did not create continuation pages');
  assert(state.notes[0].gaps.length > 0, 'Long footnote was not split');
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, state.notes[0].position + 2)));
  assert(pageStatus.current === 1, 'Selecting a footnote reports its source-order page instead of its physical page');
  const root = document.createElement('section');
  root.className = 'document-renderer';
  root.style.cssText = '--page-width:210mm;--page-height:120mm;--page-padding-top:15mm;--page-padding-bottom:15mm;--page-padding-left:22mm;--page-padding-right:22mm';
  root.innerHTML = '<div class="document-pagination-source markdown-rendered-html"></div><div data-document-pages></div>';
  root.querySelector('.document-pagination-source').appendChild(DOMSerializer.fromSchema(wysiwygSchema).serializeFragment(editor.state.doc.content));
  document.body.appendChild(root);
  const exported = window.InfiniteDocumentRenderer.paginate(root, false);
  assert(exported.ok && exported.pages > 1, 'Export did not paginate notes');
  const noteText = [...root.querySelectorAll('[data-document-pages] .footnote-content')].map(node => node.textContent).join('');
  assert(noteText === definition('f1').querySelector('.footnote-content').textContent, 'Export lost or duplicated footnote content');
  assert(root.querySelector('[data-document-pages] > :first-child .document-footnotes'), 'Export footnote lost its first reference page');
  for (const content of root.querySelectorAll('[data-document-pages] .document-page-content')) {
    const area = content.querySelector('.document-footnotes');
    if (!area) continue;
    const bounds = area.getBoundingClientRect();
    for (const body of content.children) {
      if (body === area) continue;
      assert(body.getBoundingClientRect().bottom <= bounds.top + 1, 'Export body overlaps footnotes');
    }
  }
  root.remove();
  // Definitions may precede their references; source order is independent of
  // physical placement. Tables still repeat headers in exported page fragments.
  await mount('[^f1]: 表格脚注。\n\n[^plain]: 原位尾注。\n\n| 编号 | 内容 |\n| --- | --- |\n'
    + Array.from({ length: 30 }, (_, index) => `| ${index} | 表格内容${index === 8 ? '[^f1]' : ''} |`).join('\n'));
  checkNotes();
  assert(paginationKey.getState(editor.state).notes.length === 1, 'Footnote preceding reference was not placed');
  root.querySelector('.document-pagination-source').replaceChildren(DOMSerializer.fromSchema(wysiwygSchema).serializeFragment(editor.state.doc.content));
  // markdown-rs, used by production export, emits a separate thead.
  for (const table of root.querySelectorAll('.document-pagination-source table')) {
    const head = document.createElement('thead');
    head.appendChild(table.rows[0]); table.prepend(head);
  }
  document.body.appendChild(root);
  const tableExport = window.InfiniteDocumentRenderer.paginate(root, false);
  assert(tableExport.ok && tableExport.pages > 1, 'Table with notes did not paginate');
  const tables = [...root.querySelectorAll('[data-document-pages] table')];
  assert(tables.every(table => table.tHead), 'Footnote export stopped repeating table headers');
  assert(tables.reduce((count, table) => count + table.tBodies[0].rows.length, 0) === 30, 'Table export lost or duplicated body rows');
  const referencePage = root.querySelector('[data-document-pages] [data-footnote-reference="f1"]').closest('.document-page');
  assert(referencePage.querySelector('.document-footnotes [data-footnote-definition="f1"]'), 'Table footnote is on the wrong export page');
  assert(!root.querySelector('[data-document-pages] .document-footnotes [data-footnote-definition="plain"]'), 'Export relocated an endnote');
  root.remove();
  await mount('<table><tr><td><ol><li>尾注[^1] 与脚注[^f2]，代码 <code>[^1]</code>。</li></ol></td></tr></table>'
    + '\n\n[^1]: 表格尾注。\n\n[^f2]: 表格脚注。');
  assert(editor.view.dom.querySelector('td [data-footnote-reference="1"]')?.textContent === '[1]', 'Legacy endnote remained literal');
  assert(editor.view.dom.querySelector('td code')?.textContent === '[^1]', 'Code example became a reference');
  assert(getComputedStyle(definition('1')).position !== 'absolute', 'Table endnote did not stay in the document flow');
  assert(checkNotes().notes.length === 1, 'Legacy table footnote was not paginated');
  const gridLine = text => '| ' + text.padEnd(24) + ' |';
  const gridBorder = '+' + '-'.repeat(26) + '+';
  await mount('Outside[^f3].\n\n' + [
    gridBorder, gridLine('[^f3]: Nested footnote.'), gridBorder,
  ].join('\n'));
  assert(definition('f3')?.closest('td'), 'Grid footnote lost its editable source cell');
  assert(checkNotes().notes.length === 1, 'Grid footnote referenced outside its table was not paginated');
  root.querySelector('.document-pagination-source').replaceChildren(DOMSerializer.fromSchema(wysiwygSchema).serializeFragment(editor.state.doc.content));
  document.body.appendChild(root);
  assert(window.InfiniteDocumentRenderer.paginate(root, false).ok, 'Grid footnote export failed');
  assert(root.querySelectorAll('[data-document-pages] [data-footnote-definition="f3"]').length === 1, 'Grid footnote was duplicated on export');
  assert(root.querySelector('[data-document-pages] .document-footnotes [data-footnote-definition="f3"]'), 'Grid footnote did not export at the page bottom');
  root.remove();
  await mount('第一行[^f1]。\n\n' + '后续正文中文 English。'.repeat(80) + '\n\n[^f1]: ' + '很长的脚注内容 English 👩🏽‍💻 **加粗**。'.repeat(100));
  const originY = editor.view.dom.getBoundingClientRect().top;
  const contentHeight = 90 * 96 / 25.4;
  const stride = 120 * 96 / 25.4 + 20;
  const noteWalker = document.createTreeWalker(definition('f1'), NodeFilter.SHOW_TEXT);
  let noteTextNode;
  while ((noteTextNode = noteWalker.nextNode())) {
    const range = document.createRange(); range.selectNodeContents(noteTextNode);
    for (const rect of range.getClientRects()) {
      if (!rect.width || !rect.height) continue;
      const physical = Math.floor(((rect.top + rect.bottom) / 2 - originY) / stride);
      assert(rect.top - originY >= physical * stride - 1.5 && rect.bottom - originY <= physical * stride + contentHeight + 1.5,
        `Footnote continuation escaped the content area: ${rect.top - originY}–${rect.bottom - originY} on ${physical + 1}`);
    }
  }
  const chrome = [...page.querySelectorAll('.infinite-pm-page-chrome')];
  const walker = document.createTreeWalker(definition('f1'), NodeFilter.SHOW_TEXT);
  let text;
  while ((text = walker.nextNode())) {
    const range = document.createRange(); range.selectNodeContents(text);
    for (const rect of range.getClientRects()) for (const gap of chrome) {
      const bounds = gap.getBoundingClientRect();
      assert(rect.bottom <= bounds.top + 1 || rect.top >= bounds.bottom - 1, `Footnote text overlaps page chrome: ${rect.top}–${rect.bottom}, ${bounds.top}–${bounds.bottom}`);
    }
  }
  surface.className = 'infinite-pm-surface seamless';
  await settled();
  assert(getComputedStyle(definition('f1')).position !== 'absolute', 'Seamless mode retained floating notes');
  assert(!editor.view.dom.querySelector('.infinite-note-continuation-gap'), 'Seamless mode retained continuation spacers');
  surface.className = 'infinite-pm-surface paged';
  await mount(source);
  window.__paginationResult = { ok: true, scenario: 'notes', pages: state.positions.length + 1, exportPages: exported.pages };
} catch (error) {
  window.__paginationResult = { ok: false, error: String(error), stack: error.stack };
} finally { document.getElementById('result').textContent = JSON.stringify(window.__paginationResult); } })();
