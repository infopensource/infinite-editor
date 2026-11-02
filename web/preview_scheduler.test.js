import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { DocumentScheduler } from './document_scheduler.js';
import { renderScheduledPreview } from './preview_scheduler.js';

function setup(t) {
  const dom = new JSDOM('<div id="host"></div><section class="markdown-preview-pane"><div id="root"></div><div id="staging">latest</div></section>', { pretendToBeVisual: true });
  const originals = new Map();
  for (const [key, value] of Object.entries({ window: dom.window, document: dom.window.document,
    requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window), cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window) })) {
    originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  const scheduler = new DocumentScheduler();
  scheduler.reset(1);
  const scope = scheduler.attach('source', document.getElementById('host'));
  const api = { getScheduler: () => scheduler, syncPreview() {} };
  const config = { hostId: 'host', previewId: 'pane', rootId: 'root', stagingId: 'staging', documentRevision: 1, editRevision: 0 };
  t.after(() => {
    scope.dispose();
    for (const cancel of scheduler.waits.values()) cancel();
    dom.window.close();
    for (const [key, original] of originals) original ? Object.defineProperty(globalThis, key, original) : delete globalThis[key];
  });
  return { scheduler, scope, api, config, frame: () => new Promise(resolve => requestAnimationFrame(resolve)) };
}

test('a preview awaiting renderer scripts is cancelled by new content and cannot publish later', async t => {
  const h = setup(t);
  const old = renderScheduledPreview(h.api, h.config);
  await h.frame(); await h.frame();
  h.scheduler.commitEdit(1, true);
  assert.equal((await old).stale, true);
  let published = 0;
  window.InfiniteMathRenderer = {};
  window.InfiniteDocumentRenderer = { updatePreview() { published++; return { ok: true }; } };
  window.dispatchEvent(new window.Event('infinite-document-renderer-ready'));
  assert.equal(published, 0);
  assert.equal(h.scope.tasks.size, 0);
  assert.equal((await renderScheduledPreview(h.api, { ...h.config, editRevision: 1 })).ok, true);
  assert.equal(published, 1);
});

test('disposing a view releases a waiting preview, even before renderer scripts load', async t => {
  const h = setup(t);
  const waiting = renderScheduledPreview(h.api, h.config);
  await h.frame(); await h.frame();
  h.scope.dispose();
  assert.equal((await waiting).stale, true);
  assert.equal(h.scope.tasks.size, 0);
});

test('a preview from an older committed revision is rejected before touching the DOM', async t => {
  const h = setup(t);
  h.scheduler.commitEdit(2, true);
  const original = document.getElementById('root').innerHTML;
  assert.equal((await renderScheduledPreview(h.api, h.config)).stale, true);
  assert.equal(document.getElementById('root').innerHTML, original);
  assert.equal(h.scheduler.waits.size, 0);
});
