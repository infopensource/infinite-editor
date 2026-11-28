import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const code = readFileSync(new URL('./plugins/package_transport.js', import.meta.url), 'utf8');
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

function harness(window = {}) {
  const timers = new Map(), sent = [];
  let timerId = 0, receiver, rejectReceiver, sendError;
  const dioxus = {
    send(message) { if (sendError) throw sendError; sent.push(message); },
    recv: () => new Promise((resolve, reject) => { receiver = resolve; rejectReceiver = reject; }),
  };
  const execute = new AsyncFunction('window', 'dioxus', 'setTimeout', 'clearTimeout', code);
  const lifetime = execute(window, dioxus,
    callback => { const id = ++timerId; timers.set(id, callback); return id; },
    id => timers.delete(id));
  const transport = window.InfinitePackage;
  return {
    window, transport, timers, sent, lifetime,
    failSend(error) { sendError = error; },
    failReceive(error) { rejectReceiver(error); },
    async receive(message) { receiver(message); await Promise.resolve(); },
    expire() { for (const callback of [...timers.values()]) callback(); },
    async shutdown() { transport.dispose(); receiver({ shutdown: true }); await lifetime; },
  };
}

test('package replies and canceled requests release timers and abort listeners', async () => {
  const h = harness(), abort = new AbortController();
  try {
    const first = h.transport.request({ action: 'read' }, abort.signal);
    const id = h.sent.at(-1).id;
    assert.equal(getEventListeners(abort.signal, 'abort').length, 1);
    abort.abort();
    await assert.rejects(first, /已停止/);
    assert.equal(h.timers.size, 0);
    assert.equal(getEventListeners(abort.signal, 'abort').length, 0);

    const nextAbort = new AbortController();
    const second = h.transport.request({ action: 'read' }, nextAbort.signal);
    const nextId = h.sent.at(-1).id;
    await h.receive({ id, value: 'late canceled reply' });
    assert.equal(h.timers.size, 1);
    await h.receive({ id: nextId, value: { content: '正文 😀' } });
    assert.deepEqual(await second, { content: '正文 😀' });
    assert.equal(h.timers.size, 0);
    assert.equal(getEventListeners(nextAbort.signal, 'abort').length, 0);
  } finally { await h.shutdown(); }
});

test('package timeouts release listeners and do not block later requests', async () => {
  const h = harness(), abort = new AbortController();
  try {
    const request = h.transport.request({ action: 'list' }, abort.signal);
    h.expire();
    await assert.rejects(request, /超时/);
    assert.equal(h.timers.size, 0);
    assert.equal(getEventListeners(abort.signal, 'abort').length, 0);
    const next = h.transport.request({ action: 'status' });
    await h.receive({ id: h.sent.at(-1).id, value: { available: true } });
    assert.deepEqual(await next, { available: true });
  } finally { await h.shutdown(); }
});

test('disposing a package transport rejects pending and future requests', async () => {
  const h = harness(), abort = new AbortController();
  const request = h.transport.request({ action: 'list' }, abort.signal);
  h.transport.dispose();
  h.transport.dispose();
  await assert.rejects(request, /通道已关闭/);
  await assert.rejects(h.transport.request({ action: 'status' }), /通道已关闭/);
  assert.equal(h.timers.size, 0);
  assert.equal(getEventListeners(abort.signal, 'abort').length, 0);
  assert.equal(h.sent.filter(message => message.shutdown).length, 1);
  await h.receive({ shutdown: true });
  await h.lifetime;
  assert.equal(h.window.InfinitePackage, undefined);
});

test('failed sends and channel failures clean up pending requests', async () => {
  const h = harness(), abort = new AbortController();
  h.failSend(new Error('send failed'));
  await assert.rejects(h.transport.request({ action: 'read' }, abort.signal), /send failed/);
  assert.equal(h.timers.size, 0);
  assert.equal(getEventListeners(abort.signal, 'abort').length, 0);

  h.failSend(null);
  const pending = h.transport.request({ action: 'read' }, abort.signal);
  const failure = assert.rejects(h.lifetime, /channel failed/);
  h.failReceive(new Error('channel failed'));
  await assert.rejects(pending, /通道已关闭/);
  await failure;
  assert.equal(h.timers.size, 0);
  assert.equal(getEventListeners(abort.signal, 'abort').length, 0);
  assert.equal(h.window.InfinitePackage, undefined);
});

test('an old channel finishing cannot delete its replacement', async () => {
  const window = {}, old = harness(window);
  const pending = old.transport.request({ action: 'read' });
  const current = harness(window);
  await assert.rejects(pending, /通道已关闭/);
  await old.receive({ shutdown: true });
  await old.lifetime;
  assert.equal(window.InfinitePackage, current.transport);
  await current.shutdown();
});

test('pre-aborted requests and declined writes never reach Rust', async () => {
  const h = harness({ confirm: () => false }), abort = new AbortController();
  try {
    abort.abort();
    await assert.rejects(h.transport.request({ action: 'read' }, abort.signal), /已停止/);
    assert.deepEqual(await h.transport.request({ action: 'write', path: 'notes/a.md' }),
      { applied: false, cancelled: true });
    assert.equal(h.sent.length, 0);
    assert.equal(h.timers.size, 0);
  } finally { await h.shutdown(); }
});
