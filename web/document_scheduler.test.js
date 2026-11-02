import assert from 'node:assert/strict';
import test from 'node:test';
import { DocumentScheduler, documentScheduler } from './document_scheduler.js';

const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const setup = t => {
  const scheduler = new DocumentScheduler();
  scheduler.reset(1);
  const scope = scheduler.attach('source', { isConnected: true });
  t.after(() => { scheduler.cancelTransition(); scheduler.scope?.dispose(); });
  return { scheduler, scope };
};

test('separately bundled callers share one scheduler per window, not across windows', () => {
  const first = {}, second = {};
  assert.equal(documentScheduler(first), documentScheduler(first));
  assert.notEqual(documentScheduler(first), documentScheduler(second));
});

test('a newer task cancels queued work in the same lane without blocking another lane', async t => {
  const { scope } = setup(t);
  const calls = [];
  const old = scope.schedule('preview', () => calls.push('old'), { delay: 20 });
  const latest = scope.schedule('preview', () => calls.push('latest'), { delay: 1 });
  const commit = scope.schedule('commit', () => calls.push('commit'), { content: false });
  assert.equal((await old.promise).status, 'cancelled');
  await Promise.all([latest.promise, commit.promise]);
  assert.deepEqual(calls, ['commit', 'latest']);
  assert.equal(scope.tasks.size, 0);
});

test('running work loses commit permission immediately, even if the producer ignores cancellation', async t => {
  const { scheduler, scope } = setup(t);
  const gate = deferred();
  let committed = false, cleaned = 0;
  const old = scope.schedule('pagination', async job => {
    job.cleanup(() => cleaned++);
    await gate.promise;
    job.commit(() => { committed = true; });
  });
  scheduler.contentChanged();
  assert.equal((await old.promise).status, 'cancelled');
  assert.equal(old.signal.aborted, true);
  assert.equal(cleaned, 1);
  let drained = false;
  old.drained.then(() => { drained = true; });
  await Promise.resolve();
  assert.equal(drained, false, 'cancellation must not pretend the producer has stopped');
  gate.resolve();
  await old.drained;
  assert.equal(committed, false);
});

test('uncommitted edits invalidate derived work while a pending content commit survives', async t => {
  const { scheduler, scope } = setup(t);
  const gate = deferred();
  const commit = scope.schedule('content-commit', () => gate.promise, { content: false });
  const layout = scope.task('pagination');
  scheduler.contentChanged();
  assert.equal(scheduler.editRevision, 0);
  assert.equal(layout.signal.aborted, true);
  assert.equal(commit.signal.aborted, false);
  scheduler.commitEdit(1);
  gate.resolve('saved');
  assert.deepEqual(await commit.promise, { status: 'completed', value: 'saved' });
});

test('view epochs reject an old result after the same mode and revision are remounted', async t => {
  const { scheduler, scope } = setup(t);
  const old = scope.task('restore');
  const stamp = scheduler.stamp();
  scheduler.attach('wysiwyg');
  const remounted = scheduler.attach('source');
  assert.equal(remounted.mode, scope.mode);
  assert.equal(scheduler.isCurrent(stamp), false);
  assert.equal(old.current(), false);
  assert.equal((await old.promise).status, 'cancelled');
});

test('new documents cancel work and reject results even when edit revisions repeat', async t => {
  const { scheduler, scope } = setup(t);
  const old = scope.task('preview', { edit: true });
  scheduler.reset(2);
  assert.equal(old.current(), false);
  assert.equal((await old.promise).status, 'cancelled');
  const current = scope.task('preview', { edit: true });
  assert.equal(current.stamp.documentRevision, 2);
  assert.equal(current.current(), true);
});

test('transition preparation is non-destructive and rejects edits made before confirmation', t => {
  const { scheduler, scope } = setup(t);
  scope.hooks.prepare = () => ({ ok: true, document_revision: 1, edit_revision: 0, markdown: 'latest' });
  const prepared = scheduler.beginTransition('wysiwyg');
  assert.equal(scope.active, true);
  scheduler.contentChanged();
  assert.equal(scheduler.commitTransition(prepared.switch_id).stale, true);
  assert.equal(scope.active, true);
  assert.equal(scheduler.transition, null);
});

test('only the accepted transition can commit; mounting remains exclusive until ready', t => {
  const { scheduler, scope } = setup(t);
  scope.hooks.prepare = () => ({ ok: true, markdown: 'latest' });
  const first = scheduler.beginTransition('wysiwyg');
  const latest = scheduler.beginTransition('wysiwyg');
  assert.equal(scheduler.commitTransition(first.switch_id).ok, false);
  assert.equal(scheduler.commitTransition(latest.switch_id).ok, true);
  assert.equal(scope.active, true);
  assert.equal(scheduler.beginTransition('source').deferred, true);
  const target = scheduler.attach('wysiwyg');
  assert.equal(scope.active, false);
  assert.equal(scheduler.completeMount(scope), false);
  assert.equal(scheduler.completeMount(target), true);
  assert.equal(scheduler.transition, null);
});

test('composition refusal leaves the live view and existing tasks untouched', t => {
  const { scheduler, scope } = setup(t);
  const task = scope.task('pagination');
  scope.hooks.prepare = () => ({ ok: false, deferred: true, reason: 'composition' });
  assert.equal(scheduler.beginTransition('wysiwyg').reason, 'composition');
  assert.equal(scheduler.transition, null);
  assert.equal(scope.active, true);
  assert.equal(task.current(), true);
});

test('coalescing preserves the first request deadline; keep does not postpone a content commit', async t => {
  const { scheduler, scope } = setup(t);
  const old = scope.schedule('preview', () => {}, { delay: 30, maxWait: 40 });
  const latest = scope.schedule('preview', () => {}, { delay: 30, maxWait: 40 });
  assert.equal(latest.queuedAt, old.queuedAt);
  scheduler.contentChanged();
  const replacement = scope.schedule('preview', () => {}, { delay: 30, maxWait: 40 });
  assert.equal(replacement.queuedAt, old.queuedAt, 'new keystrokes must not restart the maximum wait');
  assert.equal(scope.schedule('preview', () => assert.fail('duplicate'), { keep: true }), replacement);
  assert.equal((await replacement.promise).status, 'completed');
});

test('layout waits are event-driven, and disposing or failing the view releases waiters', async t => {
  const { scheduler, scope } = setup(t);
  const task = scope.task('mount-ready', { content: false });
  const ready = scope.waitForLayout(task.signal);
  scope.setLayoutState('working');
  scope.setLayoutState('idle');
  await ready;
  assert.equal(scope.layoutListeners.size, 0);
  scope.setLayoutState('pending');
  const cancelled = scope.waitForLayout(task.signal);
  scheduler.attach('wysiwyg');
  await assert.rejects(cancelled, { name: 'AbortError' });
  assert.equal(scope.layoutListeners.size, 0);
});

test('preview waits track committed revisions and release superseded listeners', async t => {
  const { scheduler, scope } = setup(t);
  const old = scheduler.waitForView('preview', 'source', 1, 1);
  const oldRejected = assert.rejects(old, { name: 'AbortError' });
  const current = scheduler.waitForView('preview', 'source', 1, 2);
  scheduler.commitEdit(2, true);
  await oldRejected;
  assert.equal(await current, scope);
  assert.equal(scheduler.waits.size, 0);
  assert.equal(scheduler.listeners.size, 0);
});

test('layout failure releases readiness and scroll restoration; a later layout can recover', async t => {
  const { scope } = setup(t);
  const restore = scope.task('scroll-restore', { content: false });
  const waiting = scope.waitForLayout();
  scope.setLayoutState('error');
  await assert.rejects(waiting, /页面排版失败/);
  assert.equal((await restore.promise).status, 'cancelled');
  assert.equal(scope.layoutListeners.size, 0);
  scope.setLayoutState('pending');
  const retry = scope.waitForLayout();
  scope.setLayoutState('idle');
  await retry;
  assert.equal(scope.layoutListeners.size, 0);
});

test('a failed queued task reports failure and does not poison subsequent work', async t => {
  t.mock.method(console, 'error', () => {});
  const { scheduler, scope } = setup(t);
  const failed = scope.schedule('preview', () => { throw new Error('renderer failed'); });
  assert.equal((await failed.promise).status, 'error');
  const next = scope.schedule('preview', () => 'recovered');
  assert.equal((await next.promise).value, 'recovered');
  assert.equal(scheduler.metrics.failed, 1);
});
