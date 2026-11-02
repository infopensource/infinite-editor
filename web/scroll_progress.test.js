import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { anchorScrollTop, restoreScrollProgress } from './scroll_progress.js';

function harness(t) {
  const dom = new JSDOM('<main><div></div></main>');
  const element = dom.window.document.querySelector('main');
  const frames = new Map(), timers = new Map();
  let sequence = 0, observer, heightReads = 0, writes = 0, scrollTop = 0;
  const replacements = {
    requestAnimationFrame: callback => { const id = ++sequence; frames.set(id, callback); return id; },
    cancelAnimationFrame: id => frames.delete(id),
    setTimeout: callback => { const id = ++sequence; timers.set(id, callback); return id; },
    clearTimeout: id => timers.delete(id),
    MutationObserver: class {
      constructor(callback) { this.callback = callback; observer = this; }
      observe() { this.connected = true; }
      disconnect() { this.connected = false; }
    },
  };
  for (const [key, value] of Object.entries(replacements)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    t.after(() => original ? Object.defineProperty(globalThis, key, original) : delete globalThis[key]);
  }
  t.after(() => dom.window.close());
  Object.defineProperties(element, {
    scrollHeight: { get: () => { heightReads++; return 1500; } },
    clientHeight: { value: 500 }, offsetHeight: { value: 500 },
    scrollTop: { get: () => scrollTop, set: value => { writes++; scrollTop = value; } },
  });
  return { dom, element, frames, timers,
    get observer() { return observer; }, get heightReads() { return heightReads; }, get writes() { return writes; },
    frame() { const callbacks = [...frames.values()]; frames.clear(); for (const callback of callbacks) callback(); },
  };
}

test('pending pagination sleeps without layout reads and restoration releases all work after settling', t => {
  const h = harness(t);
  let ready = false, anchorReads = 0;
  restoreScrollProgress(h.element, 0.5, () => ready, () => { anchorReads++; return null; });
  h.frame();
  assert.equal(h.frames.size, 0);
  assert.equal(h.heightReads, 0);
  assert.equal(anchorReads, 0);
  ready = true;
  h.observer.callback();
  for (let i = 0; i < 8; i++) h.frame();
  assert.equal(h.element.scrollTop, 500);
  assert.equal(h.writes, 1);
  assert.equal(h.frames.size, 0);
  assert.equal(h.timers.size, 0);
  assert.equal(h.observer.connected, false);
});

test('unstable layouts have a finite frame budget and pending work has a timeout', t => {
  const h = harness(t);
  let reads = 0;
  restoreScrollProgress(h.element, 0.5, () => true, () => ++reads % 2 ? 100 : 200);
  for (let i = 0; i < 140; i++) h.frame();
  assert.ok(reads <= 120);
  assert.equal(h.frames.size, 0);
  assert.equal(h.timers.size, 0);
  restoreScrollProgress(h.element, 0.5, () => false);
  h.frame();
  for (const callback of [...h.timers.values()]) callback();
  assert.equal(h.observer.connected, false);
  assert.equal(h.timers.size, 0);
});

test('user input cancels in capture phase even when the editor stops propagation', t => {
  const h = harness(t);
  restoreScrollProgress(h.element, 0.5);
  const child = h.element.firstChild;
  child.addEventListener('keydown', event => event.stopPropagation());
  child.dispatchEvent(new h.dom.window.Event('keydown', { bubbles: true }));
  h.frame();
  assert.equal(h.writes, 0);
  assert.equal(h.frames.size, 0);
  assert.equal(h.observer.connected, false);
});

test('anchor geometry converts screen pixels back to unscaled scroll coordinates', t => {
  const h = harness(t);
  for (const scale of [0.5, 1, 1.5, 2]) {
    h.element.scrollTop = 100;
    h.element.getBoundingClientRect = () => ({ top: 80, height: 500 * scale });
    const textTop = 80 + (700 - 100) * scale;
    assert.equal(anchorScrollTop(h.element, textTop, 20), 700 - 20 / scale);
  }
});
