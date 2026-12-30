import { defaultPageFurniture } from "../../page_furniture.js";
import { MinimalWysiwygEditor } from '../../wysiwyg/editor.js';
import { paginationKey } from '../../wysiwyg/plugins/pagination.js';
import { DOMSerializer } from 'prosemirror-model';
import { NodeSelection, TextSelection } from 'prosemirror-state';
import { redo, undo } from 'prosemirror-history';
import { toolbarCommands } from '../../wysiwyg/commands/toolbar.js';
import { wysiwygSchema } from '../../wysiwyg/schema.js';
import { richInsertTransaction } from '../../wysiwyg/text_insert.js';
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
function checkNotes(scale = 1) {
  const state = paginationKey.getState(editor.state);
  const origin = editor.view.dom.getBoundingClientRect();
  for (const note of state.notes) {
    const node = editor.view.nodeDOM(note.position);
    assert(getComputedStyle(node).position === 'absolute', 'Footnote did not leave body flow');
    assert(Math.abs((node.getBoundingClientRect().top - origin.top) / scale - note.top) < 1, 'Footnote placement drifted');
  }
  return state;
}
(async () => { try {
  const source = '引用脚注[^f1]和普通注释[^plain]。\n\n[^plain]: 保持原位。\n\n后续正文。\n\n[^f1]: 页底注释 **格式**。';
  await mount(source);
  checkNotes();
  assert(editor.view.dom.querySelector('[data-footnote-reference="f1"]').textContent === '1', 'Type marker leaked into reference label');
  assert(definition('f1').querySelector('.footnote-label').textContent === '1', 'Type marker leaked into note label');
  assert(editor.getMarkdown().includes('[^f1]'), 'Formatting the label rewrote the Markdown identifier');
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
    const body = content.querySelector('.document-page-body');
    assert(getComputedStyle(area).position === 'static', 'Export did not put notes in the page layout');
    assert(body.scrollHeight <= body.clientHeight + 1, 'Export body paint exceeds its reserved area');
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
  const nearBottom = Array.from({ length: 15 }, (_, index) =>
    'Paragraph ' + index + ' shows why footnotes need their own layout space. This paragraph has enough text to wrap.').join('\n\n');
  const paper = '<abstract>\n\nSummary with a reference[^f7].\n\n[^f7]: A definition nested inside the abstract.\n\n</abstract>\n\n'
    + nearBottom + '\n\nA final reference[^f9].\n\n[^f9]: ' + 'Notes can contain several measured lines. '.repeat(12);
  for (const key of ['nature-article', 'humanities', 'plos-manuscript']) {
    surface.className = 'infinite-pm-surface paged paper-theme paper-theme-' + key;
    surface.style.setProperty('--document-line-height', key === 'plos-manuscript' ? '2' : '1.5');
    for (const scale of [.66, 1.2]) {
      surface.style.transform = 'scale(' + scale + ')';
      surface.style.transformOrigin = 'top left';
      await mount(paper);
      const planned = checkNotes(scale);
      assert(planned.notes.length === 2, 'Nested note and ordinary note must both be placed');
      const y = editor.view.dom.getBoundingClientRect().top;
      const measure = note => (editor.view.nodeDOM(note.position).getBoundingClientRect().top - y) / scale;
      const bodyEnds = new Map();
      const text = document.createTreeWalker(editor.view.dom, NodeFilter.SHOW_TEXT);
      while (text.nextNode()) {
        const node = text.currentNode;
        if (node.parentElement.closest('[data-footnote-definition], .infinite-pm-page-gap, [contenteditable=false]')) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        for (const rect of range.getClientRects()) {
          if (rect.width <= 0 || rect.height <= 0) continue;
          const top = (rect.top - y) / scale;
          const bottom = (rect.bottom - y) / scale;
          const page = Math.floor((top + bottom) / 2 / stride) + 1;
          bodyEnds.set(page, Math.max(bodyEnds.get(page) ?? 0, bottom));
        }
      }
      for (const note of planned.notes) {
        const bottom = bodyEnds.get(note.page);
        assert(bottom == null || bottom <= measure(note) + 1, 'Text overlaps footnotes in ' + key + ' at zoom ' + scale + ': ' + JSON.stringify({bottom,note,planned:planned.positions,origin:y, actual:measure(note), gaps:[...editor.view.dom.querySelectorAll('.infinite-pm-page-gap')].map(gap=>({top:(gap.getBoundingClientRect().top-y)/scale,bottom:(gap.getBoundingClientRect().bottom-y)/scale}))}));
      }
    }
  }
  surface.style.removeProperty('transform');
  surface.style.removeProperty('--document-line-height');
  await settled();
  editor.view.dom.querySelector('.paper-abstract-edit').click();
  const title = editor.view.dom.querySelector('.paper-abstract-title-input');
  title.value = 'Notes in an abstract';
  title.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  await settled();
  assert(editor.getMarkdown().includes('<abstract title="Notes in an abstract">'), 'Abstract controls stopped editing their title');
  surface.className = 'infinite-pm-surface seamless';
  await settled();
  assert(getComputedStyle(definition('f7')).position !== 'absolute', 'Seamless mode retained floating notes');
  assert(!editor.view.dom.querySelector('.infinite-note-continuation-gap'), 'Seamless mode retained continuation spacers');
  surface.className = 'infinite-pm-surface paged';
  await mount(source);
  const escaped = "引用[^\\f1]。\n\n[^\\f1]: 脚注标签保留前缀。";
  await mount(escaped);
  assert(checkNotes().notes.length === 1, 'Escaped marker did not produce a footnote');
  assert(editor.view.dom.querySelector('[data-footnote-reference]').textContent === '[f1]', 'Escaped reference lost the f prefix');
  assert(editor.view.dom.querySelector('.footnote-label').textContent === '[f1]', 'Escaped definition lost the f prefix');
  assert(editor.getMarkdown() === escaped, 'Escaped identifier did not survive serialization');
  root.querySelector('.document-pagination-source').replaceChildren(DOMSerializer.fromSchema(wysiwygSchema).serializeFragment(editor.state.doc.content));
  document.body.appendChild(root);
  assert(window.InfiniteDocumentRenderer.paginate(root, false).ok, 'Escaped note did not paginate for export');
  assert(root.querySelector('[data-document-pages] .document-footnotes .footnote-label')?.textContent === '[f1]', 'Export lost the escaped footnote label');
  root.remove();
  const reordered = 'First.[^f1] Inserted.[^f3] Last.[^f2] Again.[^f1]\n\n[^f1]: Mill, *On Liberty* (1859) **ch 1**, ***para 9***.\n\n[^f2]: Hart.\n\n[^f3]: Feinberg.';
  await mount(reordered);
  const labels = dom => [...dom.querySelectorAll('[data-footnote-reference]')].map(node => node.textContent).join(',');
  assert(labels(editor.view.dom) === '1,2,3,1', 'Footnotes followed insertion IDs instead of first use');
  assert(editor.getMarkdown() === reordered, 'Renumbering changed source identifiers');
  assert(definition('f3').querySelector('.footnote-label').textContent === '2', 'Inserted note lost its label');
  assert(definition('f3').getBoundingClientRect().top < definition('f2').getBoundingClientRect().top, 'Footnotes out of visual order');
  assert(getComputedStyle(definition('f3')).borderTopWidth === '0px', 'Per-note rule remains');
  assert(editor.view.dom.querySelectorAll('[data-note-first]').length === 1, 'Expected one separator');
  root.querySelector('.document-pagination-source').replaceChildren(DOMSerializer.fromSchema(wysiwygSchema).serializeFragment(editor.state.doc.content));
  document.body.appendChild(root);
  const rawHTML = root.querySelector('.document-pagination-source').innerHTML;
  assert(window.InfiniteDocumentRenderer.paginate(root, false).ok, 'Reordered export failed');
  const pages = root.querySelector('[data-document-pages]');
  assert(labels(pages) === '1,2,3,1', 'Exported references diverged');
  const preview = document.createElement('div');
  document.body.appendChild(preview);
  window.InfiniteDocumentRenderer.updatePreview(preview, rawHTML, {});
  assert(labels(preview) === '1,2,3,1', 'Preview numbers diverged');
  for (const dom of [editor.view.dom, preview, pages]) {
    const note = dom.querySelector('[data-footnote-definition="f1"] .footnote-content');
    assert(note.querySelector('em')?.textContent === 'On Liberty' && note.querySelector('strong')?.textContent === 'ch 1'
      && note.querySelector('strong em, em strong')?.textContent === 'para 9', 'Citation lost mixed formatting');
  }
  preview.remove();
  assert([...pages.querySelectorAll('.footnote-label')].map(n => n.textContent).join(',') === '1,2,3', 'Exported notes out of order');
  root.remove();
  const first = editor.view.dom.querySelector('[data-footnote-reference]');
  const start = editor.view.posAtDOM(first.parentNode, [...first.parentNode.childNodes].indexOf(first));
  editor.view.dispatch(editor.state.tr.delete(start, start + 1));
  await settled();
  assert(labels(editor.view.dom) === '1,2,3', 'Removing the first reference failed to renumber the remaining notes');
  assert(definition('f3').querySelector('.footnote-label').textContent === '3' && definition('f3').querySelector('.footnote-content').textContent.startsWith('Mill,'), 'Reused note did not move to its new position');
  assert(editor.getMarkdown().startsWith('First. Inserted.[^f1] Last.[^f2] Again.[^f3]'), 'Deleting first citation did not update stored identifiers');
  await mount('First.[^f1] Second.[^f2] Third.[^f3] Fourth.[^f4] (p. 104)\n\n[^f1]: Mill.\n\n[^f2]: Feinberg.\n\n[^f3]: Hart.\n\n[^f4]: Simester and von Hirsch (n 2) 41 fn 18.');
  const end = editor.state.doc.firstChild.content.size + 1;
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, end)));
  editor.view.dispatch(richInsertTransaction(editor.state, { from: end, to: end }, {
    id: 'f5', inline: [
      { type: 'text', marks: [{ type: 'em' }], text: 'Reference re Section 293 of the Criminal Code of Canada' },
      { type: 'text', text: ' 2011 BCSC 1588 [1181], [1192]–[1194]; Simester and von Hirsch (n 3) 206–208.' },
    ],
  }));
  await settled();
  assert(checkNotes().notes.length === 5, 'New footnote remained in the text flow');
  assert(labels(editor.view.dom) === '1,2,3,4,5', 'New reference at paragraph end lost numbering');
  assert(definition('f5').querySelector('.footnote-label').textContent === '5' && definition('f5').querySelector('em'), 'New note lost numbering or emphasis');
  const second = editor.view.dom.querySelector('[data-footnote-reference="f2"]');
  const middle = editor.view.posAtDOM(second.parentNode, [...second.parentNode.childNodes].indexOf(second));
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, middle)));
  editor.view.dispatch(richInsertTransaction(editor.state, { from: middle, to: middle }, { id: 'f6', text: 'New second note.' }));
  await settled();
  assert(labels(editor.view.dom) === '1,2,3,4,5,6', 'Middle insertion lost numbering');
  assert(definition('f2').querySelector('.footnote-content').textContent === 'New second note.', 'New footnote used the wrong stored ID');
  assert(definition('f3').querySelector('.footnote-content').textContent === 'Feinberg.', 'Following footnote definition was not renumbered');
  assert(definition('f6').querySelector('em') && editor.getMarkdown().includes('[^f3]: Feinberg.'), 'Renumbering did not preserve the stored footnotes');
  editor.view.dispatch(editor.state.tr.delete(middle, middle + 1));
  await settled();
  assert(labels(editor.view.dom) === '1,2,3,4,5', 'Middle deletion left a numbering gap');
  assert(definition('f2').querySelector('.footnote-content').textContent === 'Feinberg.' && editor.getMarkdown().includes('[^f2]: Feinberg.'), 'Following definition did not return to its stored number');
  assert(definition('f6').querySelector('.footnote-content').textContent === 'New second note.', 'Deleting a citation lost its unreferenced content');
  assert(getComputedStyle(definition('f6')).display === 'none', 'Unreferenced footnote appeared in the body flow');
  definition('f5').scrollIntoView({ block: 'center' });
  const furniture = defaultPageFurniture();
  furniture.footer.enabled = true;
  furniture.footer.center = [{ kind: "page" }];
  surface.dataset.pageFurniture = JSON.stringify(furniture);
  const citations = [
    'John Stuart Mill, On Liberty (1859) ch 1, para 9.',
    'Joel Feinberg, Harm to Others (OUP 1984) 33–36; AP Simester and Andreas von Hirsch, Crimes, Harms, and Wrongs: On the Principles of Criminalisation (Hart Publishing 2011) 36–38.',
    'Joel Feinberg, Harmless Wrongdoing (OUP 1988) xxvii–xxix; Stuart P Green, Lying, Cheating, and Stealing: A Moral Theory of White-Collar Crime (OUP 2006) 39–40, 44; Simester and von Hirsch (n 2) 21–23, 38.',
    'Simester and von Hirsch (n 2) 41 fn 18.',
  ];
  const pageBreak = '\n\n<!-- infinite-editor:page-break -->\n\n';
  surface.className = 'infinite-pm-surface paged paper-theme paper-theme-humanities';
  surface.style.setProperty('--document-font-family', '"Times New Roman", serif');
  // Force an extra line while the references still carry source brackets.
  const narrow = document.createElement("style");
  narrow.textContent = ".ProseMirror > p:has([data-footnote-reference]) { width: 196px; text-indent: 0; }";
  document.head.append(narrow);
  for (const scale of [.8, 1, .67]) {
    surface.style.transform = 'scale(' + scale + ')';
    await mount('Cover' + pageBreak + 'First.[^f1] Second.[^f2] Third.[^f3] Fourth.[^f4]\n\n' + nearBottom + '\n\n'
      + citations.map((note, i) => '[^f' + (i + 1) + ']: ' + note).join('\n\n'));
    const planned = checkNotes(scale);
    const last = definition('f4');
    last.scrollIntoView({block:'center'});
    await pause(100);
    const range = document.createRange();
    range.selectNodeContents(last.querySelector('.footnote-content'));
    const line = range.getBoundingClientRect();
    const edge = page.querySelectorAll('.infinite-pm-page-chrome')[1]?.getBoundingClientRect().top;
    assert(planned.notes.length === 4 && planned.notes.every(note => note.page === 2), 'Expected four notes on page two');
    assert(line.bottom <= edge, 'Last line under footer at ' + scale + ': ' + JSON.stringify({line,edge}));
    const footer = page.querySelector('.infinite-page-footer[data-page-number="2"]');
    assert(footer?.textContent === "2" && footer.getBoundingClientRect().top >= line.bottom, "Page number overlaps the last footnote");
  }
  narrow.remove();
  surface.style.removeProperty('transform');
  for (const entry of ['toolbar', 'Ctrl+Enter']) {
    await mount(['Opening[^f1]', 'Second', 'Third', 'Fourth', 'Closing'].join(pageBreak)
      + '\n\n[^f1]: First page note');
    const { view } = editor;
    const original = view.state.doc;
    const end = checkNotes().notes[0].position - 1;
    view.dispatch(view.state.tr.setSelection(TextSelection.create(original, end)));
    editor.focus();
    view.domAtPos(end, -1).node.parentElement.scrollIntoView({ block: 'end' });
    await pause(80);
    if (entry === 'toolbar') {
      toolbarCommands(wysiwygSchema).page_break(view.state, view.dispatch, view);
    } else {
      view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true }));
    }
    const inserted = view.state.doc;
    assert(view.state.selection.$from.depth === 1 && view.state.selection.$from.parent.type.name === 'paragraph',
      entry + ' moved selection into the footnote: ' + inserted);
    await settled();
    assert(pageStatus.current === 6, entry + ' landed on page ' + pageStatus.current);
    const caret = view.coordsAtPos(view.state.selection.head);
    assert(caret.top >= 0 && caret.bottom <= innerHeight, entry + ' left the new page outside the viewport: ' + caret.top);
    assert(undo(view.state, view.dispatch) && view.state.doc.eq(original), entry + ' undo failed');
    assert(redo(view.state, view.dispatch) && view.state.doc.eq(inserted), entry + ' redo failed');
    view.dispatch(view.state.tr.insertText('Next page'));
    assert(view.state.doc.lastChild.eq(original.lastChild), entry + ' typed into the footnote');
    assert(editor.getMarkdown().includes('Closing' + pageBreak + 'Next page'), entry + ' lost next page text');
  }
  for (const key of ['Backspace', 'Delete', 'deleteContentBackward', 'deleteContentForward']) {
    await mount(['Opening[^f1]', 'Second', 'Third', 'Fourth', 'Closing', '[^f1]: First page note'].join(pageBreak));
    const marker = [...editor.view.dom.querySelectorAll('[data-page-break]')].at(-1);
    const position = editor.view.posAtDOM(marker.parentNode, [...marker.parentNode.childNodes].indexOf(marker));
    const { view } = editor;
    view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, position)));
    editor.focus();
    marker.scrollIntoView({ block: 'center' });
    await pause(80);
    const original = view.state.doc;
    const expected = view.state.tr.delete(position, position + 1).doc;
    const event = key.startsWith('deleteContent')
      ? new InputEvent('beforeinput', { inputType: key, bubbles: true, cancelable: true })
      : new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
    view.dom.dispatchEvent(event);
    assert(event.defaultPrevented, key + ' left native deletion enabled');
    await settled();
    assert(view.state.doc.eq(expected), key + ' changed more than the page break');
    assert(view.state.selection.head === position - 1 && view.state.selection.empty,
      key + ' left the body at ' + view.state.selection.head + ', expected ' + (position - 1));
    const caret = view.coordsAtPos(view.state.selection.head);
    assert(caret.top >= 0 && caret.bottom <= innerHeight, key + ' scrolled away from the closing paragraph');
    assert(undo(view.state, view.dispatch) && view.state.doc.eq(original), key + ' failed to undo the deletion');
  }
  window.__paginationResult = { ok: true, scenario: 'notes', pages: state.positions.length + 1, exportPages: exported.pages };
} catch (error) {
  window.__paginationResult = { ok: false, error: String(error), stack: error.stack };
} finally { document.getElementById('result').textContent = JSON.stringify(window.__paginationResult); } })();
