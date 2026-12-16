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
    document.getElementById('result').textContent = JSON.stringify({ ok: true, results });
  } catch (error) {
    document.getElementById('result').textContent = JSON.stringify({ ok: false, error: error.stack });
  }
})();
