import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { installDocumentFitWidth, installDocumentZoom, reconcileDocumentScroll } from './document_zoom.js';

test('fit width follows available space, pauses for manual zoom, and resumes after editor replacement', async () => {
  const { window } = new JSDOM(`<div class="word-shell"><div class="document-workspace">
    <aside></aside><main class="editor-surface"><div class="infinite-pm-surface" style="padding:0 32px">
    <article class="infinite-pm-page"></article></div></main></div><input class="zoom-fit-bridge" type="hidden"></div>`);
  let frame, onResize;
  window.requestAnimationFrame = callback => { frame = callback; return 1; };
  window.cancelAnimationFrame = () => { frame = null; };
  const observed = new Set();
  window.ResizeObserver = class {
    constructor(callback) { onResize = callback; }
    observe(element) { observed.add(element); }
    disconnect() { observed.clear(); }
  };
  const flush = () => { const callback = frame; frame = null; callback?.(); };
  const workspace = window.document.querySelector('.document-workspace');
  const viewport = window.document.querySelector('main');
  const bridge = window.document.querySelector('input');
  let width = 1000, sidebar = 46;
  Object.defineProperty(workspace, 'clientWidth', { get: () => width });
  workspace.getBoundingClientRect = () => ({ left: 0 });
  viewport.getBoundingClientRect = () => ({ left: sidebar });
  Object.defineProperty(viewport.querySelector('article'), 'offsetWidth', { value: 794 });
  let percentage = 100, updates = 0;
  bridge.addEventListener('input', () => { percentage = Number(bridge.value); updates++; });
  const dispose = installDocumentFitWidth(window);
  const toggle = enabled => window.dispatchEvent(new window.CustomEvent('infinite-editor-fit-width', { detail: enabled }));
  flush(); assert.equal(percentage, 100);
  width = 680; onResize(); flush(); assert.ok(percentage < 75);
  const collapsed = percentage;
  sidebar = 260; onResize(); flush(); assert.ok(percentage < collapsed);
  assert.ok(observed.has(workspace.firstElementChild));
  const count = updates;
  onResize(); flush(); assert.equal(updates, count, 'unchanged dimensions should not emit new zoom updates');
  toggle(false); percentage = 150;
  width = 1000; onResize(); flush(); assert.equal(percentage, 150);
  toggle(true); flush(); assert.ok(percentage < 100);
  viewport.classList.add('markdown-mode'); onResize(); flush();
  assert.equal(observed.size, 0);
  viewport.classList.remove('markdown-mode');
  const replacement = viewport.querySelector('article').cloneNode();
  Object.defineProperty(replacement, 'offsetWidth', { value: 560 });
  viewport.querySelector('article').replaceWith(replacement);
  await Promise.resolve(); flush();
  assert.ok(observed.has(replacement));
  assert.equal(percentage, 100);
  viewport.firstElementChild.classList.add('seamless');
  width = 480; onResize(); flush(); assert.equal(percentage, 100);
  dispose(); assert.equal(observed.size, 0);
  window.close();
});

test('zoom clamps retained horizontal scroll using new paper geometry, preserving vertical position', () => {
  const { window } = new JSDOM('<main class="editor-surface" style="padding:0 32px"><article class="infinite-pm-page"></article></main>');
  const viewport = window.document.querySelector('main');
  Object.defineProperty(viewport.firstChild, 'offsetWidth', { value: 600 });
  let width = 400;
  Object.defineProperty(viewport, 'clientWidth', { get: () => width });
  Object.defineProperty(viewport, 'scrollWidth', { value: 1200 });
  viewport.scrollLeft = 500;
  viewport.scrollTop = 600;
  reconcileDocumentScroll(window);
  assert.equal(viewport.scrollLeft, 264);
  width = 900;
  reconcileDocumentScroll(window);
  assert.equal(viewport.scrollLeft, 0);
  assert.equal(viewport.scrollTop, 600);
  viewport.classList.add('markdown-mode');
  viewport.scrollLeft = 100;
  reconcileDocumentScroll(window);
  assert.equal(viewport.scrollLeft, 100);
  window.close();
});

test('document zoom captures shortcuts and gestures, batches input, and leaves normal scroll alone', () => {
  const { window } = new JSDOM('<div class="word-shell"><input class="zoom-slider" type="range" min="50" max="200" step="10" value="100"></div>');
  let callback;
  window.requestAnimationFrame = fn => { callback = fn; return 1; };
  window.cancelAnimationFrame = () => { callback = null; };
  const flush = () => { const fn = callback; callback = null; fn?.(); };
  const dispose = installDocumentZoom(window);
  const input = window.document.querySelector('input');
  let updates = 0;
  input.addEventListener('input', () => updates++);
  const key = value => {
    const event = new window.KeyboardEvent('keydown', { key: value, ctrlKey: true, cancelable: true, bubbles: true });
    input.dispatchEvent(event);
    assert.equal(event.defaultPrevented, true);
  };
  key('-'); key('-'); flush();
  assert.equal(input.value, '80');
  assert.equal(updates, 1);
  key('+'); flush(); assert.equal(input.value, '90');
  key('0'); flush(); assert.equal(input.value, '100');
  const wheel = new window.WheelEvent('wheel', { ctrlKey: true, deltaY: -80, cancelable: true });
  window.dispatchEvent(wheel); flush();
  assert.equal(wheel.defaultPrevented, true);
  assert.equal(input.value, '120');
  const scroll = new window.WheelEvent('wheel', { deltaY: 100, cancelable: true });
  window.dispatchEvent(scroll);
  assert.equal(scroll.defaultPrevented, false);
  for (const [type, scale] of [['gesturestart', 1], ['gesturechange', 2], ['gestureend', 2]]) {
    const event = new window.Event(type, { cancelable: true });
    event.scale = scale;
    window.dispatchEvent(event);
    assert.equal(event.defaultPrevented, true);
  }
  flush(); assert.equal(input.value, '200');
  key('+'); flush(); assert.equal(input.value, '200');
  dispose();
  const event = new window.KeyboardEvent('keydown', { key: '-', ctrlKey: true, cancelable: true });
  window.dispatchEvent(event);
  assert.equal(event.defaultPrevented, false);
  window.close();
});

test('source mode ignores document zoom and cancels queued zoom without browser fallback', () => {
  const { window } = new JSDOM('<div class="word-shell"><main class="editor-surface"></main><input class="zoom-slider" value="150"></div>');
  let frame;
  window.requestAnimationFrame = fn => { frame = fn; return 1; };
  window.cancelAnimationFrame = () => {};
  const dispose = installDocumentZoom(window);
  const slider = window.document.querySelector('input');
  const surface = window.document.querySelector('main');
  const key = () => window.dispatchEvent(new window.KeyboardEvent('keydown', { key: '+', ctrlKey: true, cancelable: true }));
  key();
  surface.classList.add('markdown-mode'); slider.disabled = true;
  frame(); frame = null;
  assert.equal(slider.value, '150');
  key();
  const wheel = new window.WheelEvent('wheel', { ctrlKey: true, deltaY: -80, cancelable: true });
  window.dispatchEvent(wheel);
  assert.equal(wheel.defaultPrevented, true);
  assert.equal(frame, null);
  assert.equal(slider.value, '150');
  surface.classList.remove('markdown-mode'); slider.disabled = false;
  key(); frame();
  assert.equal(slider.value, '160');
  dispose(); window.close();
});
