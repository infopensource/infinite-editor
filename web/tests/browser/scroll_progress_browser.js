import '../../editor.js';
import { TextSelection } from 'prosemirror-state';
import { WysiwygBridgeSession } from '../../wysiwyg/bridge/session.js';
import { remarkReferenceBackend } from '../../wysiwyg/markdown/backend.js';
import { readScrollProgress } from '../../scroll_progress.js';
import { EditorView } from '@codemirror/view';

const api = window.InfiniteMarkdownEditor;
const markdown = '# 开头的跨页表格\n\n| 编号 | 正文 |\n| --- | --- |\n' +
  Array.from({ length: 100 }, (_, index) => `| ${index} | 表格中的第 ${index} 行 |`).join('\n') + '\n\n' +
  Array.from({ length: 120 }, (_, index) =>
  `## 第 ${index + 1} 节\n\n` + '滚动进度同步测试，包含换行的长段落。English text. '.repeat(8)).join('\n\n');
const ast = remarkReferenceBackend.parse(markdown);
const richMarkup = document.querySelector('.infinite-pm-surface').outerHTML;
const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
const check = (value, message) => { if (!value) throw new Error(message); };
let session;
let richZoom = 1;

function mountRich() {
  document.body.innerHTML = `<main class="editor-surface" style="position:fixed;inset:0;overflow:auto;--editor-zoom:${richZoom}">${richMarkup}</main>
    <textarea id="bridge" hidden></textarea><pre id="result" hidden></pre>`;
  session = new WysiwygBridgeSession({
    host: document.getElementById('host'), bridge: document.getElementById('bridge'),
    ast, markdown, documentRevision: 1, documentSession: api,
  });
  check(session.editor.state.doc.textContent.includes('第 120 节'), 'Rich editor lost document content');
}

function mountSource(withPreview) {
  session.destroy();
  document.body.innerHTML = `<main class="editor-surface markdown-mode" style="position:fixed;inset:0;overflow:hidden">
    <div class="markdown-workspace ${withPreview ? 'with-preview' : 'immersive'}"><section class="markdown-editor-pane"><div class="markdown-editor-stack">
    <div id="source" class="markdown-code-editor"></div></div></section>
    ${withPreview ? '<div class="markdown-split-line"></div><section id="preview" class="markdown-preview-pane preview-ready"><div id="markdown-math-preview" class="markdown-rendered-html" style="height:40000px">预览</div></section>' : ''}
    </div></main>
    <textarea id="bridge" hidden></textarea><pre id="result" hidden></pre>`;
  check(api.mount('source', 'bridge', markdown, 1, withPreview ? 'preview' : null).ok, 'Source mount failed');
}

async function settled() {
  let previous = -1, stable = 0;
  for (let attempt = 0; attempt < 180; attempt++) {
    await frame();
    const element = document.querySelector('.cm-scroller') ?? document.querySelector('.editor-surface');
    const state = document.querySelector('.infinite-pm-page')?.dataset.paginationState;
    stable = (!state || state === 'idle') && previous === element.scrollHeight ? stable + 1 : 0;
    previous = element.scrollHeight;
    if (stable >= 10) return element;
  }
  throw new Error('Editor layout did not settle');
}

(async () => {
  try {
    await document.fonts.ready;
    mountRich();
    let rich = await settled();
    const { view } = session.editor;
    let position;
    view.state.doc.descendants((node, pos) => {
      if (node.text === '第 60 节') position = pos + 1;
    });
    check(position, 'Missing middle heading');
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, position)));
    view.focus();
    rich.scrollTop += view.coordsAtPos(position).top - rich.clientHeight / 2;
    view.dispatch(view.state.tr.insertText('测'));
    session.flushChange();
    await settled();
    const beforeUndo = rich.scrollTop;
    view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', keyCode: 90, ctrlKey: true, bubbles: true }));
    await settled();
    check(!view.state.doc.textContent.includes('第测 60 节'), 'Ctrl+Z did not restore the heading');
    check(Math.abs(rich.scrollTop - beforeUndo) < 3, `Ctrl+Z moved viewport from ${beforeUndo} to ${rich.scrollTop}`);
    view.dispatch(view.state.tr.setSelection(TextSelection.atStart(view.state.doc)));
    const results = [];
    for (const [richRatio, sourceRatio, zoom] of [[0.45, 0.73, 0.5], [1, 0, 1], [0.2, 1, 1.5], [0.6, 0.3, 2]]) {
      richZoom = zoom;
      rich.style.setProperty('--editor-zoom', zoom);
      window.dispatchEvent(new Event('infinite-editor-zoom'));
      await settled();
      rich.scrollTop = richRatio * (rich.scrollHeight - rich.clientHeight);
      await frame();
      const expectedSource = readScrollProgress(rich);
      check(session.prepareModeSwitch().ok, 'Rich switch failed');
      const expectedSourceAnchor = api.getSnapshot().scrollAnchor;
      const expectedSelection = api.getSnapshot().selection;
      mountSource(richRatio !== 1);
      const source = await settled();
      const actualSource = readScrollProgress(source);
      if (expectedSourceAnchor) {
        const sourceView = EditorView.findFromDOM(document.querySelector('.cm-editor'));
        const coords = sourceView.coordsAtPos(expectedSourceAnchor.source);
        check(coords && Math.abs(coords.top - source.getBoundingClientRect().top - expectedSourceAnchor.offset) < 2,
          `Rich → source did not preserve the visible text: ${JSON.stringify({ expectedSourceAnchor, coords })}`);
      } else check(Math.abs(actualSource - expectedSource) < 0.015, 'Boundary progress changed');
      const preview = document.getElementById('preview');
      if (preview) check(Math.abs(readScrollProgress(preview) - actualSource) < 0.015,
        'Preview did not follow restored source progress');
      // The caret stays at the start while the user scrolls elsewhere.
      check(api.getSnapshot().selection.head === expectedSelection.head && expectedSelection.head < 20,
        'Scroll unexpectedly moved the caret');
      source.scrollTop = sourceRatio * (source.scrollHeight - source.clientHeight);
      await frame();
      const expectedRich = readScrollProgress(source);
      check(api.prepareModeSwitch('source').ok, 'Source switch failed');
      const expectedRichAnchor = api.getSnapshot().scrollAnchor;
      mountRich();
      rich = await settled();
      const actualRich = readScrollProgress(rich);
      if (expectedRichAnchor) {
        const position = session.editor.positionMapper.sourceToProseMirror(expectedRichAnchor.source);
        const coords = session.editor.view.coordsAtPos(position);
        check(Math.abs(coords.top - rich.getBoundingClientRect().top - expectedRichAnchor.offset) < 2,
          `Source → rich did not preserve the visible text: ${JSON.stringify({ expectedRichAnchor, coords })}`);
      } else check(Math.abs(actualRich - expectedRich) < 0.015, 'Boundary progress changed');
      results.push({ zoom, expectedSource, actualSource, expectedRich, actualRich,
        sourceAnchor: expectedSourceAnchor?.source, richAnchor: expectedRichAnchor?.source });
    }
    session.destroy();
    api.initialize('新文档', 2, 'bridge');
    check(api.getSnapshot().scrollProgress === null, 'New document inherited scroll progress');

    // Multi-page footnote Ctrl+Z must preserve page gaps and floating notes frame-by-frame.
    const noteParagraphs = [];
    for (let i = 1; i <= 40; i++) {
      noteParagraphs.push(`Paragraph ${i}: ` + 'Even though plural marriage has strong moral grounds for punishment in theory, positive law takes a different path. '.repeat(3) + `[^f${i}] Tail text for paragraph ${i}.`);
    }
    for (let i = 1; i <= 40; i++) {
      noteParagraphs.push(`[^f${i}]: Footnote citation number ${i} with legal reference details.`);
    }
    const noteMarkdown = noteParagraphs.join('\n\n');
    document.body.innerHTML = `<main class="editor-surface" style="position:fixed;inset:0;overflow:auto;--editor-zoom:1">${richMarkup}</main>
      <textarea id="bridge" hidden></textarea><pre id="result" hidden></pre>`;
    session = new WysiwygBridgeSession({
      host: document.getElementById('host'), bridge: document.getElementById('bridge'),
      ast: remarkReferenceBackend.parse(noteMarkdown), markdown: noteMarkdown,
      documentRevision: 3, documentSession: api, changeDebounceMs: 1000,
    });
    const noteContainer = document.querySelector('.editor-surface');
    const notePage = document.querySelector('.infinite-pm-page');
    await settled();

    async function assertNoUndoJump(label, setupFn, { maxGapDrop = 0, maxCaretDrift = 5, maxScrollDrift = 5 } = {}) {
      await setupFn();
      await settled();
      const { view: noteView } = session.editor;
      const beforeScroll = noteContainer.scrollTop;
      const beforeGaps = noteView.dom.querySelectorAll('.infinite-pm-page-gap').length;
      const beforeCaret = noteView.coordsAtPos(noteView.state.selection.head).top;
      check(beforeGaps >= 2, `${label}: expected multi-page footnote gaps, got ${beforeGaps}`);
      let tracing = true;
      let minGaps = beforeGaps;
      let maxCaretDiff = 0;
      let maxScrollDiff = 0;
      const sample = () => {
        const gaps = noteView.dom.querySelectorAll('.infinite-pm-page-gap').length;
        const head = Math.min(noteView.state.selection.head, noteView.state.doc.content.size);
        const caretTop = noteView.coordsAtPos(head).top;
        minGaps = Math.min(minGaps, gaps);
        maxCaretDiff = Math.max(maxCaretDiff, Math.abs(caretTop - beforeCaret));
        maxScrollDiff = Math.max(maxScrollDiff, Math.abs(noteContainer.scrollTop - beforeScroll));
      };
      const tick = () => {
        if (!tracing) return;
        sample();
        requestAnimationFrame(tick);
      };
      session.command('undo');
      sample();
      requestAnimationFrame(tick);
      await settled();
      tracing = false;
      sample();
      check(beforeGaps - minGaps <= maxGapDrop, `${label}: page gaps dropped from ${beforeGaps} to ${minGaps}`);
      check(maxCaretDiff <= maxCaretDrift, `${label}: caret jumped by ${maxCaretDiff}px`);
      check(maxScrollDiff <= maxScrollDrift, `${label}: scrollTop jumped by ${maxScrollDiff}px`);
      return { label, beforeGaps, minGaps, maxCaretDiff, maxScrollDiff, state: notePage.dataset.paginationState };
    }

    const undoChecks = [];
    undoChecks.push(await assertNoUndoJump('split-paragraph-after-gap', async () => {
      const { view: noteView } = session.editor;
      const gaps = [...noteView.dom.querySelectorAll('p .infinite-pm-page-gap')];
      const gap = gaps[Math.min(4, gaps.length - 1)];
      check(gap, 'Missing paragraph with inline page gap');
      const p = gap.closest('p');
      const pos = noteView.posAtDOM(p.lastChild, Math.max(0, (p.lastChild.textContent?.length ?? 1) - 5));
      noteView.dispatch(noteView.state.tr.setSelection(TextSelection.create(noteView.state.doc, pos)));
      noteView.focus();
      noteContainer.scrollTop += noteView.coordsAtPos(pos).top - 250;
      await frame();
      noteView.dispatch(noteView.state.tr.insertText('AFTERGAP '));
      session.flushChange();
    }));

    undoChecks.push(await assertNoUndoJump('floating-footnote-edit', async () => {
      const { view: noteView } = session.editor;
      const note = noteView.dom.querySelector('[data-footnote-definition="f10"] p');
      check(note, 'Missing floating footnote f10');
      const pos = noteView.posAtDOM(note.firstChild, 5);
      noteView.dispatch(noteView.state.tr.setSelection(TextSelection.create(noteView.state.doc, pos)));
      noteView.focus();
      noteContainer.scrollTop += noteView.coordsAtPos(pos).top - 250;
      await frame();
      noteView.dispatch(noteView.state.tr.insertText('NOTEEDIT '));
      session.flushChange();
    }));

    undoChecks.push(await assertNoUndoJump('footnote-ref-renumber', async () => {
      const { view: noteView } = session.editor;
      let refPos = null;
      let count = 0;
      noteView.state.doc.descendants((node, pos) => {
        if (node.type.name === 'footnote_reference' && ++count === 12) refPos = pos;
      });
      check(refPos !== null, 'Missing 12th footnote reference');
      noteView.dispatch(noteView.state.tr.setSelection(TextSelection.create(noteView.state.doc, refPos)));
      noteView.focus();
      noteContainer.scrollTop += noteView.coordsAtPos(refPos).top - 250;
      await frame();
      noteView.dispatch(noteView.state.tr.delete(refPos, refPos + 1));
      session.flushChange();
    }, { maxGapDrop: 1 }));

    undoChecks.push(await assertNoUndoJump('without-richSnapshot-doc', async () => {
      const p19Offset = noteMarkdown.indexOf('Paragraph 19:');
      check(p19Offset >= 0, 'Missing Paragraph 19 in fixture');
      api.initialize(noteMarkdown, 4, 'bridge', 0);
      api.setDocumentSelection(p19Offset, p19Offset, null);
      session.setDocument({
        ast: remarkReferenceBackend.parse(noteMarkdown),
        markdown: noteMarkdown,
        documentRevision: 4,
        editRevision: 0,
      });
      await settled();
      const editedMarkdown = noteMarkdown.replace('Paragraph 19:', 'Paragraph 19 EDITED:');
      api.replaceAll(editedMarkdown, 'source', 'input.type', true, { anchor: p19Offset, head: p19Offset }, null);
      const nextSnap = api.getSnapshot();
      session.setDocument({ ...nextSnap, ast: remarkReferenceBackend.parse(nextSnap.markdown) });
      await settled();
      const { view: noteView } = session.editor;
      noteContainer.scrollTop += noteView.coordsAtPos(noteView.state.selection.head).top - 250;
      await frame();
    }));

    session.destroy();
    document.getElementById('result').textContent = JSON.stringify({ ok: true, results, undoChecks });
  } catch (error) {
    document.getElementById('result').textContent = JSON.stringify({ ok: false, error: error.stack });
  }
})();
