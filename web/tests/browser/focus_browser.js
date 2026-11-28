import '../../editor.js';
import { WysiwygBridgeSession } from '../../wysiwyg/bridge/session.js';
import { remarkReferenceBackend } from '../../wysiwyg/markdown/backend.js';
import { getPaginationMetrics } from '../../wysiwyg/plugins/pagination.js';
import markdown from '../../../examples/test-document/document.md';
import sample from '../../../examples/test-document/document.assets/sample-image.png';
import pasted from '../../../examples/test-document/document.assets/pasted-image-295868-1.png';
import mark from '../../../examples/test-document/document.assets/editor-mark.png';

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const errors = [];
const originalError = console.error.bind(console);
console.error = (...values) => {
  errors.push(values.map(value => value instanceof Error ? `${value}\n${value.stack}` : String(value)).join(' '));
  originalError(...values);
};
const surface = document.querySelector('.infinite-pm-surface');
const viewport = document.createElement('main');
viewport.className = 'editor-surface';
viewport.style.cssText = 'position:fixed;inset:0;overflow:auto';
surface.before(viewport);
viewport.appendChild(surface);
const page = surface.querySelector('.infinite-pm-page');
page.style.cssText = '--page-width:210mm;--page-height:297mm;--page-padding-top:25mm;--page-padding-bottom:25mm;--page-padding-left:22mm;--page-padding-right:22mm';
surface.style.fontFamily = 'system-ui';
document.body.insertAdjacentHTML('beforeend', '<textarea id="bridge" hidden></textarea>');
const session = new WysiwygBridgeSession({
  host: document.getElementById('host'), bridge: document.getElementById('bridge'),
  markdown, ast: remarkReferenceBackend.parse(markdown), documentRevision: 1,
  resources: { 'document.assets/sample-image.png': sample,
    'document.assets/pasted-image-295868-1.png': pasted, 'document.assets/editor-mark.png': mark },
});
window.focusSession = session;
const view = session.editor.view;
const labels = ['本样例已经启用', '打开“插入', '从“布局”', '12. 查阅', '选中这段中文', '在 50%',
  '拖动 Markdown', '在所见即所得输入', '输入中文时保留'];
const checks = [];
let pointSequence = 0;
window.focusPoint = async index => {
  const block = [...view.dom.querySelectorAll('p,h2')].find(node => node.textContent.startsWith(labels[index]));
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  const text = walker.nextNode();
  return textPoint(text, block, labels[index]);
};
async function textPoint(text, block, label) {
  const range = document.createRange();
  range.setStart(text, 1); range.setEnd(text, 2);
  const initial = range.getBoundingClientRect();
  const bounds = viewport.getBoundingClientRect();
  const scale = bounds.height / viewport.offsetHeight || 1;
  // Scroll each target to a different screen coordinate so consecutive native
  // clicks are single clicks rather than an accidental double/triple click.
  const fraction = 0.2 + (pointSequence++ % 4) * 0.2;
  viewport.scrollTop += ((initial.top + initial.bottom) / 2 - bounds.top - bounds.height * fraction) / scale;
  await pause(80);
  const rect = range.getBoundingClientRect();
  const x = (rect.left + rect.right) / 2, y = (rect.top + rect.bottom) / 2;
  const hit = document.elementFromPoint(x, y);
  const caret = document.caretRangeFromPoint?.(x, y);
  return { x, y, label, expected: view.posAtDOM(text, 1),
    mapped: view.posAtCoords({ left: x, top: y }),
    caret: caret ? { text: caret.startContainer.textContent.slice(0, 100), offset: caret.startOffset } : null,
    blocked: !block.contains(hit), hit: hit?.outerHTML.slice(0, 250),
    stack: document.elementsFromPoint(x, y).slice(0, 5).map(node => ({ tag: node.tagName, class: node.className, note: node.closest('[data-footnote-definition]')?.dataset.footnoteDefinition })) };
}
window.focusNotePoint = async index => {
  const note = view.dom.querySelector('[data-footnote-definition="f2"]');
  const paragraphs = [...note.querySelectorAll('p')];
  const block = paragraphs[index % paragraphs.length];
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) if (walker.currentNode.length > 2) nodes.push(walker.currentNode);
  return textPoint(index < paragraphs.length ? nodes[0] : nodes.at(-1), block, `footnote f2 paragraph ${index}`);
};
window.focusSnapshot = () => ({ focused: view.hasFocus(), selection: view.state.selection.head,
  inNote: !!document.getSelection()?.anchorNode?.parentElement?.closest('[data-footnote-definition]'),
  native: { text: document.getSelection()?.anchorNode?.textContent?.slice(0, 120), offset: document.getSelection()?.anchorOffset },
  metrics: { ...getPaginationMetrics(view) }, markdown: session.editor.getMarkdown() });
(async () => {
  try {
    for (let i = 0; i < 1200 && !['idle', 'error'].includes(page.dataset.paginationState); i++) await pause(40);
    if (page.dataset.paginationState !== 'idle') throw new Error('Pagination did not finish');
    // Cancel after geometry commits, just before readiness publication. The
    // replacement must finish the handoff without another measurement pass.
    const scope = session.scope;
    const setLayoutState = scope.setLayoutState.bind(scope);
    let cancelledAfterCommit = false;
    scope.setLayoutState = state => {
      if (state === 'idle' && !cancelledAfterCommit) {
        cancelledAfterCommit = true;
        scope.cancel('pagination');
        queueMicrotask(() => scope.resumeLayout());
        return;
      }
      setLayoutState(state);
    };
    scope.setLayoutState('pending');
    window.dispatchEvent(new Event('infinite-math-renderer-ready'));
    const ready = await session.whenReady();
    scope.setLayoutState = setLayoutState;
    if (!cancelledAfterCommit || !ready.ok || page.dataset.paginationState !== 'idle') {
      throw new Error('Cancelled pagination did not release mount readiness');
    }
    for (let i = 0; i < labels.length; i++) checks.push(await window.focusPoint(i));
    const before = { ...getPaginationMetrics(view) };
    await pause(300);
    const after = { ...getPaginationMetrics(view) };
    const ok = checks.every(check => !check.blocked);
    document.getElementById('result').textContent = JSON.stringify({ ok, cancelledAfterCommit, checkedPoints: checks.length,
      ...(ok ? {} : { checks }), idle: { before, after } });
  } catch (error) {
    document.getElementById('result').textContent = JSON.stringify({ ok: false, error: String(error), stack: error.stack,
      geometry: [...document.querySelectorAll('.ProseMirror')].map(node => {
        const p = node.querySelector('p');
        const style = getComputedStyle(p);
        return { rect: node.getBoundingClientRect().toJSON(), p: p.getBoundingClientRect().toJSON(),
          font: style.font, lineHeight: style.lineHeight, width: getComputedStyle(node).width, css: node.style.cssText };
      }),
      pagination: page.dataset.paginationState, visibility: document.visibilityState, metrics: getPaginationMetrics(view), errors, checks });
  }
})();
