import { MinimalWysiwygEditor } from '../../wysiwyg/editor.js';
import { undo, redo } from 'prosemirror-history';
import { TextSelection } from 'prosemirror-state';
import { paginationKey, setPaginationBoundaries } from '../../wysiwyg/plugins/pagination.js';
import { selectedVisibleText } from '../../selection_text.js';
import { scrollSelectionIntoView } from '../../wysiwyg/plugins/selection.js';

document.getElementById('host').classList.add('document-page-content');
const editor = new MinimalWysiwygEditor(document.getElementById('host'),
  '# 很长的标题与行内 格式\n\n## 很长的标题与行内 格式\n\n' +
  'Ignore and prevent auxiliary mouse clicks on toolbar buttons\n\nMark toolbar buttons as non-submit buttons\n\n' +
  'Wrapped **bold** and *italic* text 中文选区验证 '.repeat(8));
const pause = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
const check = (value, message) => { if (!value) throw new Error(message); };
(async () => { try {
  await document.fonts.ready;
  await new Promise(resolve => setTimeout(resolve, 500));
  const before = editor.state.doc;
  const results = [];
  const viewport = document.querySelector('.editor-surface');
  const originalBounds = viewport.getBoundingClientRect();
  for (const zoom of [0.5, 0.8, 1, 1.5, 2]) {
  viewport.style.setProperty('--editor-zoom', zoom);
  window.dispatchEvent(new Event('infinite-editor-zoom'));
  for (const wholeDocument of [false, true]) {
  for (const reverse of [false, true]) {
    const from = wholeDocument ? 1 : 12;
    const to = editor.state.doc.content.size - (wholeDocument ? 1 : 10);
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc,
      reverse ? to : from, reverse ? from : to)));
    editor.focus();
    await pause();
    const bounds = viewport.getBoundingClientRect();
    check(Math.abs(bounds.width - originalBounds.width) < 1 && Math.abs(bounds.height - originalBounds.height) < 1,
      'Scaled viewport no longer fills workspace');
    const rects = [...document.querySelectorAll('.infinite-selection-layer > div')]
      .map(element => element.getBoundingClientRect()).sort((a, b) => a.top - b.top || a.left - b.left);
    check(rects.length >= 4, 'Expected cross-paragraph and wrapped selection lines');
    const height = parseFloat(getComputedStyle(editor.view.dom).lineHeight) * zoom;
    const nativeRange = document.getSelection().getRangeAt(0);
    const textRects = [];
    const walker = document.createTreeWalker(editor.view.dom, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (!nativeRange.intersectsNode(node)) continue;
      const range = document.createRange();
      range.setStart(node, node === nativeRange.startContainer ? nativeRange.startOffset : 0);
      range.setEnd(node, node === nativeRange.endContainer ? nativeRange.endOffset : node.length);
      textRects.push(...range.getClientRects());
    }
    for (const textRect of textRects) {
      if (!textRect.width || !textRect.height || textRect.bottom < 0 || textRect.top > innerHeight) continue;
      check(rects.some(rect => Math.abs((rect.top + rect.bottom - textRect.top - textRect.bottom) / 2) < 1
        && rect.left <= textRect.left + 1 && rect.right >= textRect.right - 1),
      `Selection does not align with text at zoom ${zoom}: text top ${textRect.top}, highlights ${rects.map(rect => rect.top)}`);
    }
    for (let i = 1; i < rects.length; i++) {
      const previous = rects[i - 1], current = rects[i];
      check(current.top >= previous.bottom - 0.1 || current.left >= previous.right - 0.1,
        'Selection rectangles overlap');
    }
    check(editor.state.doc.eq(before), 'Selection changed document');
    check(document.getSelection().toString().length > 0, 'Native selection was lost');
    results.push({ zoom, reverse, wholeDocument, rectangles: rects.length, height });
  }
  }
  }
  viewport.style.setProperty('--editor-zoom', 1);
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 1)));
  await pause();
  check(!document.querySelector('.infinite-selection-layer > div'), 'Collapsed selection remains painted');
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 12, 85)));
  await pause();
  // Large multi-paragraph selections must not measure every offscreen line.
  const paragraphs = Array.from({ length: 300 }, (_, i) => editor.state.schema.nodes.paragraph.create(null,
    editor.state.schema.text(`长文本段落 ${i} ` + '中文 English words '.repeat(20))));
  editor.view.dispatch(editor.state.tr.insert(editor.state.doc.content.size, paragraphs));
  await pause();
  let selectionRangeReads = 0;
  const originalRects = Range.prototype.getClientRects;
  Range.prototype.getClientRects = function () {
    selectionRangeReads++;
    return originalRects.call(this);
  };
  try {
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc,
      1, editor.state.doc.content.size - 1)));
    await pause();
    check(selectionRangeReads < 120, `Offscreen selection measured ${selectionRangeReads} ranges`);
    check(document.querySelector('.infinite-selection-layer > div'), 'Large selection missing');
  } finally {
    Range.prototype.getClientRects = originalRects;
  }
  // A terminal table must offer a real paragraph when clicking below it,
  // including after pagination and when the click lands on paper padding.
  const tableSource = '| 编号 | 内容 |\n| --- | --- |\n' +
    Array.from({ length: 120 }, (_, i) => `| ${i + 1} | 跨页测试内容 ${i + 1} |`).join('\n');
  for (const zoom of [0.5, 1, 2]) {
    viewport.style.setProperty('--editor-zoom', zoom);
    editor.setMarkdown(tableSource);
    await new Promise(resolve => setTimeout(resolve, 500));
    const table = editor.state.doc.lastChild;
    check(table.type.name === 'table', 'Fixture must end in a table');
    const tableDOM = editor.view.nodeDOM(0);
    tableDOM.scrollIntoView({ block: 'end' });
    await pause();
    const clickBelow = target => {
      const rect = editor.view.nodeDOM(0).getBoundingClientRect();
      const content = editor.view.dom.getBoundingClientRect();
      const event = new MouseEvent('mousedown', { bubbles: true, cancelable: true,
        button: 0, clientX: (content.left + content.right) / 2, clientY: rect.bottom + 12 });
      target.dispatchEvent(event);
      return event.defaultPrevented;
    };
    const original = editor.state.doc;
    const cell = tableDOM.querySelector('td');
    const cellRect = cell.getBoundingClientRect();
    cell.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true,
      button: 0, clientX: cellRect.left + 4, clientY: cellRect.top + 4 }));
    check(editor.state.doc.eq(original), 'Clicking a cell inserted a paragraph');
    for (const modifiers of [{ button: 2 }, { button: 0, shiftKey: true }]) {
      const rect = tableDOM.getBoundingClientRect();
      editor.view.dom.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true,
        clientX: rect.left + 10, clientY: rect.bottom + 12, ...modifiers }));
      check(editor.state.doc.eq(original), 'Modified click inserted a paragraph');
    }
    check(clickBelow(editor.view.dom), 'Blank editor click was not handled');
    check(editor.state.doc.childCount === 2 && editor.state.selection.$from.depth === 1,
      'Cursor remains in the terminal table');
    check(editor.state.selection.$from.parent.type.name === 'paragraph', 'Missing paragraph after table');
    editor.view.dispatch(editor.state.tr.insertText('表格后的新内容'));
    check(editor.state.doc.firstChild.eq(table), 'Typing changed table cells');
    check(editor.getMarkdown().endsWith('表格后的新内容'), 'Trailing content missing from Markdown');
    while (undo(editor.state, tr => editor.view.dispatch(tr))) {}
    check(editor.state.doc.childCount === 1, 'Undo did not restore terminal table');
    while (redo(editor.state, tr => editor.view.dispatch(tr))) {}
    check(editor.state.doc.lastChild.textContent === '表格后的新内容', 'Redo lost trailing paragraph');
    editor.setMarkdown(tableSource);
    await pause();
    check(clickBelow(editor.view.dom.closest('.infinite-pm-page')), 'Paper padding click was not handled');
    const after = editor.state.doc;
    const paragraphDOM = editor.view.nodeDOM(table.nodeSize);
    const rect = paragraphDOM.getBoundingClientRect();
    editor.view.dom.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true,
      button: 0, clientX: rect.left + 10, clientY: rect.bottom + 20 }));
    check(editor.state.doc.eq(after), 'Repeated blank click added another paragraph');
  }
  // Footnote references are inline atoms. A selection spanning a page break
  // and a reference must still paint all the selected body text.
  viewport.style.setProperty('--editor-zoom', 0.8);
  editor.setMarkdown('Start ' + 'Selected text with *emphasis* on the page. '.repeat(50)
    + '[^f1] Selected tail.\n\n[^f1]: Footnote outside the selection.');
  for (let i = 0; i < 100 && !editor.view.dom.querySelector('p .infinite-pm-page-gap'); i++) {
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  check(editor.view.dom.querySelector('p .infinite-pm-page-gap'), 'Fixture must split the paragraph across pages');
  const body = editor.state.doc.firstChild;
  const from = 7, to = body.nodeSize - 1;
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, from, to)));
  editor.focus();
  for (const target of [editor.view.dom.querySelector('p'), editor.view.dom.querySelector('[data-footnote-reference]')]) {
    target.scrollIntoView({ block: 'start' });
    await pause();
    check(editor.view.dom.classList.contains('infinite-painted-selection'), 'Footnote reference disabled selection painting');
    const range = document.getSelection().getRangeAt(0);
    const walker = document.createTreeWalker(editor.view.dom.querySelector('p'), NodeFilter.SHOW_TEXT);
    const highlights = [...document.querySelectorAll('.infinite-selection-layer > div')].map(node => node.getBoundingClientRect());
    while (walker.nextNode()) {
      const text = walker.currentNode;
      if (!range.intersectsNode(text)) continue;
      const isScript = Boolean(text.parentElement.closest('sup, sub'));
      const selected = document.createRange();
      selected.setStart(text, text === range.startContainer ? range.startOffset : 0);
      selected.setEnd(text, text === range.endContainer ? range.endOffset : text.length);
      for (const rect of selected.getClientRects()) {
        if (!rect.width || !rect.height || rect.bottom < 0 || rect.top > innerHeight) continue;
        const centerY = (rect.top + rect.bottom) / 2;
        if (isScript) {
          check(highlights.some(highlight => highlight.left <= rect.left + 1 && highlight.right >= rect.right - 1
            && highlight.top <= centerY && highlight.bottom >= centerY),
          `Missing cross-page selection highlight: ${text.textContent}`);
        } else {
          check(highlights.some(highlight => highlight.left <= rect.left + 1 && highlight.right >= rect.right - 1
            && Math.abs((highlight.top + highlight.bottom) / 2 - centerY) < 2
            && highlight.top <= rect.top + 1 && highlight.bottom >= rect.bottom - 1),
          `Misaligned body highlight near footnote: ${text.textContent} text=[${rect.top},${rect.bottom}] highlights=${JSON.stringify(highlights.map(h => [h.top, h.bottom]))}`);
        }
      }
    }
  }
  const beforePaste = editor.state.doc;
  const tail = editor.view.dom.querySelector('p').lastChild;
  document.getSelection().collapse(tail, tail.length);
  const clipboard = new DataTransfer();
  clipboard.setData('text/plain', ' Added.');
  editor.view.dom.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: clipboard }));
  check(editor.state.doc.firstChild.textContent === body.textContent + ' Added.', 'Paste replaced the old cross-page selection');
  check(editor.state.doc.lastChild.eq(beforePaste.lastChild), 'Paste changed the footnote definition');
  check(undo(editor.state, tr => editor.view.dispatch(tr)) && editor.state.doc.eq(beforePaste), 'Undo did not restore the pre-paste document');
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, from, to)));
  const restoredTail = editor.view.dom.querySelector('p').lastChild;
  document.getSelection().collapse(restoredTail, restoredTail.length);
  const layout = paginationKey.getState(editor.state);
  const boundaries = layout.positions.map((boundary, index) => index ? boundary : { ...boundary, height: boundary.height + 1 });
  check(setPaginationBoundaries(editor.view, boundaries, layout.notes), 'Fixture did not change pagination');
  check(editor.state.selection.empty && editor.state.selection.head === to && document.getSelection().isCollapsed,
    `Pagination restored the old cross-page selection: ${JSON.stringify({ selection: editor.state.selection.toJSON(), to, focused: editor.view.hasFocus(), collapsed: document.getSelection().isCollapsed, tail: restoredTail.textContent, tailType: restoredTail.nodeType })}`);

  // Source-order definitions at the document tail are drawn on earlier pages.
  // A native body range across them must neither count nor delete the notes.
  editor.setMarkdown('正文[^f1][^f2]。\n\n尾部文字\n\n[^f1]: First note.\n\n&nbsp;\n\n[^f2]: Second note.\n\n&nbsp;');
  for (let i = 0; i < 100 && paginationKey.getState(editor.state).notes.length !== 2; i++) {
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  check(paginationKey.getState(editor.state).notes.length === 2, 'Footnote protection fixture did not paginate');
  const protectedDoc = editor.state.doc;
  const noteNodes = [];
  protectedDoc.descendants(node => { if (node.type.name === 'footnote_definition') noteNodes.push(node); });
  const tailFrom = protectedDoc.firstChild.nodeSize + 1;
  const tailTo = protectedDoc.content.size - 1;
  const visibleTailEnd = tailFrom + protectedDoc.child(1).content.size;
  const hidden = paginationKey.getState(editor.state).hiddenSources;
  check(hidden.length === 2 && hidden.every(source => editor.view.nodeDOM(source.position).getClientRects().length === 0), 'Source-only blank paragraphs still occupy body layout');
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(protectedDoc, tailFrom, tailTo)));
  editor.focus();
  await pause();
  check(selectedVisibleText(editor.state) === '尾部文字' && editor.state.selection.to === visibleTailEnd, 'Body selection entered the hidden source area');
  const keydown = key => editor.view.dom.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  keydown('Delete');
  const remaining = [];
  editor.state.doc.descendants(node => { if (node.type.name === 'footnote_definition') remaining.push(node); });
  check(remaining.length === 2 && remaining.every((node, index) => node.eq(noteNodes[index])) && !editor.state.doc.textContent.includes('尾部文字'), 'Body deletion damaged relocated notes');
  check(undo(editor.state, tr => editor.view.dispatch(tr)) && editor.state.doc.eq(protectedDoc), 'Undo did not restore body deletion');
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, tailTo)));
  await pause();
  check(editor.state.selection.empty && editor.state.selection.head === visibleTailEnd, 'Caret entered a hidden source-only paragraph');
  keydown('ArrowRight');
  check(editor.state.selection.head === visibleTailEnd && editor.state.doc.eq(protectedDoc), 'Arrow navigation entered the source note area');
  // A new, explicitly authored blank body paragraph belongs before the notes.
  keydown('Enter');
  for (let i = 0; i < 100 && editor.view.dom.closest('.infinite-pm-page').dataset.paginationState !== 'idle'; i++) await new Promise(resolve => setTimeout(resolve, 50));
  check(editor.state.doc.child(2).type.name === 'paragraph' && editor.state.doc.child(2).content.size === 0 && editor.view.nodeDOM(visibleTailEnd + 1).getClientRects().length > 0, 'New body paragraph was hidden with the note source area');
  // Multiple numbered footnote superscripts on wrapped lines must share the
  // body line highlight rather than splitting into clipped half-height boxes.
  viewport.style.setProperty('--editor-zoom', 1);
  window.dispatchEvent(new Event('infinite-editor-zoom'));
  editor.setMarkdown(
    'Even though plural marriage has strong moral grounds for punishment in theory, positive law takes a different path. '
    + 'In family law, civil damages for adultery were abolished.[^f1] Infidelity is also generally ignored when courts divide family property on divorce.[^f2] '
    + 'Furthermore, the law removed adultery as a legal fault in divorce altogether. Consequently, seeking civil remedy has become almost impossible.\n\n'
    + '[^f1]: First numbered footnote.\n\n[^f2]: Second numbered footnote.'
  );
  for (let i = 0; i < 100 && !editor.view.dom.querySelector('.footnote-reference[data-note-number]'); i++) {
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  check(editor.view.dom.querySelectorAll('.footnote-reference[data-note-number]').length === 2,
    'Numbered footnote fixture did not format superscripts');
  const notePositions = [];
  editor.state.doc.descendants((node, pos) => {
    if (node.type.name === 'footnote_reference') notePositions.push({ pos, size: node.nodeSize });
  });
  check(notePositions.length === 2, 'Expected two footnote_reference nodes');
  const multiParagraph = editor.state.doc.firstChild;
  const checkAlignedBodyHighlights = (label) => {
    const highlights = [...document.querySelectorAll('.infinite-selection-layer > div')].map(node => node.getBoundingClientRect());
    const sel = document.getSelection();
    check(sel.rangeCount > 0, `${label}: missing native range`);
    const nativeRange = sel.getRangeAt(0);
    const pDOM = editor.view.dom.querySelector('p');
    const walker = document.createTreeWalker(pDOM, NodeFilter.SHOW_TEXT);
    const bodyRectsByLine = [];
    while (walker.nextNode()) {
      const text = walker.currentNode;
      if (!nativeRange.intersectsNode(text)) continue;
      const isScript = Boolean(text.parentElement.closest('sup, sub'));
      const r = document.createRange();
      r.setStart(text, text === nativeRange.startContainer ? nativeRange.startOffset : 0);
      r.setEnd(text, text === nativeRange.endContainer ? nativeRange.endOffset : text.length);
      for (const rect of r.getClientRects()) {
        if (!rect.width || !rect.height) continue;
        const centerY = (rect.top + rect.bottom) / 2;
        if (isScript) {
          check(highlights.some(h => h.left <= rect.left + 1 && h.right >= rect.right - 1
            && h.top <= centerY && h.bottom >= centerY),
          `${label}: missing superscript highlight`);
        } else {
          check(highlights.some(h => h.left <= rect.left + 1 && h.right >= rect.right - 1
            && Math.abs((h.top + h.bottom) / 2 - centerY) < 2
            && h.top <= rect.top + 1 && h.bottom >= rect.bottom - 1),
          `${label}: misaligned body highlight for "${text.textContent}"`);
          bodyRectsByLine.push(rect);
        }
      }
    }
    return { highlights, bodyRectsByLine };
  };
  // Full paragraph across both footnote superscripts.
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 1, multiParagraph.nodeSize - 1)));
  editor.focus();
  await pause();
  const fullResult = checkAlignedBodyHighlights('multi-footnote full paragraph');
  for (const note of notePositions) {
    const supRect = editor.view.nodeDOM(note.pos).getBoundingClientRect();
    const matching = fullResult.highlights.filter(h => h.left <= supRect.left + 1 && h.right >= supRect.right - 1
      && h.top <= (supRect.top + supRect.bottom) / 2 && h.bottom >= (supRect.top + supRect.bottom) / 2);
    check(matching.length === 1, `Expected single merged highlight covering superscript, got ${matching.length}`);
  }
  // Selection starting directly on [^f1].
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, notePositions[0].pos, multiParagraph.nodeSize - 1)));
  editor.focus();
  await pause();
  checkAlignedBodyHighlights('selection starting at footnote');
  // Isolated selection of only [^f1] should align its vertical center with the adjacent body glyph.
  const prevCharRange = document.createRange();
  const supDOM = editor.view.nodeDOM(notePositions[0].pos);
  const prevText = supDOM.previousSibling;
  prevCharRange.setStart(prevText, prevText.length - 1);
  prevCharRange.setEnd(prevText, prevText.length);
  const bodyRect = prevCharRange.getClientRects()[0];
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, notePositions[0].pos, notePositions[0].pos + notePositions[0].size)));
  editor.focus();
  await pause();
  const isolatedHighlights = [...document.querySelectorAll('.infinite-selection-layer > div')].map(node => node.getBoundingClientRect());
  check(isolatedHighlights.length === 1, `Expected 1 highlight for isolated superscript, got ${isolatedHighlights.length}`);
  const isolatedCenter = (isolatedHighlights[0].top + isolatedHighlights[0].bottom) / 2;
  const bodyCenter = (bodyRect.top + bodyRect.bottom) / 2;
  check(Math.abs(isolatedCenter - bodyCenter) < 2,
    `Isolated superscript highlight center ${isolatedCenter} misaligned with body center ${bodyCenter}`);
  // Unfocused search scrolling must bring distant matches into view without stealing focus.
  const searchInput = document.createElement('input');
  searchInput.id = 'mock-title-search';
  document.body.appendChild(searchInput);
  const scrollLongSource = Array.from({ length: 120 }, (_, i) => `Paragraph ${i}: searchable line content ${i === 60 ? 'UNIQUE_SEARCH_TARGET' : 'filler'}.`).join('\n\n');
  editor.setMarkdown(scrollLongSource);
  await pause();
  let targetPos = -1;
  editor.state.doc.descendants((node, pos) => {
    if (node.isText) {
      const idx = node.text.indexOf('UNIQUE_SEARCH_TARGET');
      if (idx >= 0) targetPos = pos + idx;
    }
  });
  check(targetPos >= 0, 'Search target not found in fixture doc');
  for (const zoom of [0.5, 1, 2]) {
    viewport.style.setProperty('--editor-zoom', zoom);
    window.dispatchEvent(new Event('infinite-editor-zoom'));
    viewport.scrollTop = 0;
    searchInput.focus();
    await pause();
    editor.view.dispatch(editor.state.tr.setSelection(
      TextSelection.create(editor.state.doc, targetPos, targetPos + 'UNIQUE_SEARCH_TARGET'.length),
    ));
    scrollSelectionIntoView(editor.view);
    await pause();
    check(document.activeElement === searchInput, `Search scroll stole focus at zoom ${zoom}`);
    check(viewport.scrollTop > 0, `Viewport did not scroll to distant target at zoom ${zoom}`);
    const scrollerRect = viewport.getBoundingClientRect();
    const coordsStart = editor.view.coordsAtPos(targetPos, 1);
    const coordsEnd = editor.view.coordsAtPos(targetPos + 'UNIQUE_SEARCH_TARGET'.length, -1);
    const style = getComputedStyle(viewport);
    const scaleY = scrollerRect.height / (parseFloat(style.height) || viewport.offsetHeight) || 1;
    const visibleTop = scrollerRect.top;
    const visibleBottom = scrollerRect.top + viewport.clientHeight * scaleY;
    check(coordsStart.top >= visibleTop - 1 && coordsEnd.bottom <= visibleBottom + 1,
      `Target not inside viewport at zoom ${zoom}: target=[${coordsStart.top},${coordsEnd.bottom}] visible=[${visibleTop},${visibleBottom}]`);
  }
  searchInput.remove();
  viewport.style.setProperty('--editor-zoom', 1);
  document.getElementById('result').textContent = JSON.stringify({ ok: true, results, selectionRangeReads });
} catch (error) {
  document.getElementById('result').textContent = JSON.stringify({ ok: false, error: error.stack });
}
})();
