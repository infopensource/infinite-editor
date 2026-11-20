// Shared by separately bundled source, rich editor and preview scripts. Native
// input stays synchronous; only derived work and view transitions are scheduled.
const SCHEDULER = Symbol.for('infinite-editor.document-scheduler.v1');
const abortError = () => new DOMException('Superseded editor work', 'AbortError');

export class DocumentScheduler {
  constructor() {
    this.documentRevision = null;
    this.editRevision = 0;
    this.contentEpoch = 0;
    this.viewEpoch = 0;
    this.sequence = 0;
    this.scope = null;
    this.transition = null;
    this.events = [];
    this.listeners = new Set();
    this.waits = new Map();
    this.metrics = { started: 0, completed: 0, cancelled: 0, failed: 0 };
  }

  record(type, detail = {}) {
    this.events.push({ type, ...detail });
    if (this.events.length > 40) this.events.shift();
    this.notify();
  }

  notify() { for (const listener of [...this.listeners]) listener(); }

  reset(documentRevision, editRevision = 0) {
    this.cancelTransition();
    this.scope?.cancelAll();
    this.documentRevision = documentRevision;
    this.editRevision = editRevision;
    this.contentEpoch++;
    this.record('document', { documentRevision });
  }

  contentChanged() {
    this.contentEpoch++;
    this.scope?.cancelContentWork();
  }

  commitEdit(editRevision, changed = false) {
    if (changed) this.contentChanged();
    this.editRevision = editRevision;
    this.notify();
  }

  stamp() {
    return { documentRevision: this.documentRevision, editRevision: this.editRevision,
      contentEpoch: this.contentEpoch, viewEpoch: this.viewEpoch };
  }

  isCurrent(stamp, { content = true, edit = false } = {}) {
    return stamp.documentRevision === this.documentRevision && stamp.viewEpoch === this.viewEpoch
      && (!content || stamp.contentEpoch === this.contentEpoch)
      && (!edit || stamp.editRevision === this.editRevision);
  }

  attach(mode, host = null, hooks = {}) {
    if (this.transition?.state === 'prepared') this.cancelTransition();
    const previous = this.scope;
    // Dioxus may already have detached the old DOM while its JS session is
    // still alive. Commit its final immutable state before transferring ownership.
    previous?.hooks.flush?.();
    const scope = new ViewScope(this, ++this.viewEpoch, mode, host, hooks);
    this.scope = scope;
    previous?.dispose();
    this.record('view', { mode, viewEpoch: scope.epoch });
    return scope;
  }

  beginTransition(target) {
    const scope = this.scope;
    if (!scope?.active || !scope.hooks.prepare) return { ok: false, error: '编辑视图尚未就绪' };
    if (this.transition?.state === 'committed') return { ok: false, deferred: true, reason: 'mounting' };
    // A new request replaces an uncommitted request; the old DOM remains live.
    this.cancelTransition();
    const snapshot = scope.hooks.prepare(target);
    if (!snapshot?.ok) return snapshot;
    if (target === scope.mode) return { ...snapshot, unchanged: true, source_mode: scope.mode, target_mode: target };
    const id = ++this.sequence;
    const transition = { id, target, source: scope.mode, stamp: this.stamp(), snapshot, state: 'prepared' };
    transition.timeout = setTimeout(() => this.cancelTransition(id), 30_000);
    this.transition = transition;
    this.record('switch-prepared', { id, source: scope.mode, target });
    return { ...snapshot, switch_id: id, source_mode: scope.mode, target_mode: target };
  }

  commitTransition(id) {
    const transition = this.transition;
    if (!transition || transition.id !== id || transition.state !== 'prepared'
      || !this.isCurrent(transition.stamp, { edit: true })) {
      this.cancelTransition(id);
      return { ok: false, stale: true, error: '编辑状态已改变，请重新切换' };
    }
    transition.state = 'committed';
    this.scope.cancelAll();
    this.record('switch-committed', { id });
    return { ...transition.snapshot, switch_id: id, source_mode: transition.source, target_mode: transition.target };
  }

  completeMount(scope) {
    if (this.scope !== scope || !scope.active) return false;
    if (this.transition?.target === scope.mode) {
      const id = this.transition.id;
      clearTimeout(this.transition.timeout);
      this.transition = null;
      this.record('switch-ready', { id });
    }
    return true;
  }

  cancelTransition(id = this.transition?.id) {
    if (!this.transition || this.transition.id !== id) return false;
    clearTimeout(this.transition.timeout);
    const source = this.transition.source;
    const resume = this.transition.state === 'committed';
    this.transition = null;
    this.record('switch-cancelled', { id });
    if (resume && this.scope?.mode === source) this.scope.resumeLayout?.();
    return true;
  }

  diagnostics() {
    return { ...this.stamp(), mode: this.scope?.mode ?? null,
      transition: this.transition ? { id: this.transition.id, state: this.transition.state,
        source: this.transition.source, target: this.transition.target } : null,
      tasks: this.scope ? [...this.scope.tasks.values()].map(task => ({ lane: task.lane, state: task.state, stamp: task.stamp })) : [],
      metrics: { ...this.metrics }, events: this.events.slice() };
  }

  waitForView(lane, mode, documentRevision, editRevision, timeoutMs = 5000) {
    this.waits.get(lane)?.();
    return new Promise((resolve, reject) => {
      const finish = (scope, error) => {
        clearTimeout(timeout);
        this.listeners.delete(check);
        if (this.waits.get(lane) === cancel) this.waits.delete(lane);
        error ? reject(error) : resolve(scope);
      };
      const cancel = () => finish(null, abortError());
      const check = () => {
        if (this.documentRevision > documentRevision
          || (this.documentRevision === documentRevision && this.editRevision > editRevision)
          || (this.transition?.state === 'committed' && this.transition.target !== mode)) return cancel();
        if (this.documentRevision === documentRevision && this.editRevision === editRevision
          && this.scope?.current() && this.scope.mode === mode && this.scope.host?.isConnected) finish(this.scope);
      };
      const timeout = setTimeout(() => finish(null, new Error('等待编辑视图超时')), timeoutMs);
      this.listeners.add(check);
      this.waits.set(lane, cancel);
      check();
    });
  }
}

export class ViewScope {
  constructor(scheduler, epoch, mode, host, hooks) {
    Object.assign(this, { scheduler, epoch, mode, host, hooks });
    this.active = true;
    this.tasks = new Map();
    this.pendingSince = new Map();
    this.layoutState = 'pending';
    this.layoutListeners = new Set();
  }

  current() { return this.active && this.scheduler.scope === this && this.host?.isConnected !== false; }

  task(lane, { content = true, edit = false, queuedAt = performance.now() } = {}) {
    this.cancel(lane);
    const controller = new AbortController();
    const cleanups = new Set();
    const stamp = this.scheduler.stamp();
    let resolve, resolveDrained;
    const task = { lane, stamp, queuedAt, content, state: 'queued', signal: controller.signal,
      promise: new Promise(done => { resolve = done; }),
      drained: new Promise(done => { resolveDrained = done; }),
      executing: false,
      drain: () => resolveDrained(),
      current: () => task.state !== 'finished' && this.current() && !controller.signal.aborted && this.scheduler.isCurrent(stamp, { content, edit }),
      cleanup: fn => { if (task.state === 'finished') fn(); else cleanups.add(fn); return fn; },
      commit: fn => { if (!task.current()) return false; fn(); return true; },
      finish: (status = 'completed', value) => {
        if (task.state === 'finished') return;
        task.state = 'finished';
        if (status === 'cancelled') controller.abort();
        for (const cleanup of cleanups) {
          try { cleanup(); } catch (error) { console.error('Editor task cleanup failed', error); }
        }
        cleanups.clear();
        if (this.tasks.get(lane) === task) this.tasks.delete(lane);
        this.scheduler.metrics[status === 'error' ? 'failed' : status]++;
        resolve({ status, value });
        if (!task.executing) resolveDrained();
      },
      cancel: () => task.finish('cancelled'),
    };
    this.tasks.set(lane, task);
    if (!this.current()) task.cancel();
    return task;
  }

  schedule(lane, run, { delay = 0, maxWait = Infinity, frame = false, keep = false, ...policy } = {}) {
    const existing = this.tasks.get(lane);
    if (keep && existing) return existing;
    const queuedAt = existing?.queuedAt ?? this.pendingSince.get(lane) ?? performance.now();
    if (delay > 0 && Number.isFinite(maxWait)) this.pendingSince.set(lane, queuedAt);
    const task = this.task(lane, { ...policy, queuedAt });
    const execute = async () => {
      if (!task.current()) return task.cancel();
      this.pendingSince.delete(lane);
      task.state = 'running';
      task.executing = true;
      this.scheduler.metrics.started++;
      try {
        const value = await run(task);
        if (task.current()) task.finish('completed', value);
        else task.cancel();
      } catch (error) {
        if (error.name === 'AbortError' || !task.current()) task.cancel();
        else {
          task.finish('error', error);
          this.scheduler.record('task-error', { lane, error: error.message });
          console.error(`Editor ${lane} task failed`, error);
        }
      } finally {
        task.executing = false;
        task.drain();
      }
    };
    const start = () => {
      if (!task.current()) return task.cancel();
      if (frame) {
        const id = requestAnimationFrame(execute);
        task.cleanup(() => cancelAnimationFrame(id));
      } else void execute();
    };
    const wait = Math.max(0, Math.min(delay, queuedAt + maxWait - performance.now()));
    if (wait > 0) {
      const id = setTimeout(start, wait);
      task.cleanup(() => clearTimeout(id));
    } else start();
    return task;
  }

  cancel(lane) { this.tasks.get(lane)?.cancel(); }
  cancelContentWork() { for (const task of [...this.tasks.values()]) if (task.content) task.cancel(); }
  cancelAll() {
    for (const task of [...this.tasks.values()]) task.cancel();
    this.pendingSince.clear();
  }

  setLayoutState(state) {
    this.layoutState = state;
    if (state === 'error') this.cancel('scroll-restore');
    for (const listener of [...this.layoutListeners]) listener(state);
  }

  waitForLayout(signal, timeoutMs = 30_000) {
    return new Promise((resolve, reject) => {
      const finish = error => {
        clearTimeout(timeout);
        this.layoutListeners.delete(check);
        signal?.removeEventListener('abort', abort);
        error ? reject(error) : resolve();
      };
      const abort = () => finish(abortError());
      const check = () => {
        if (!this.current() || signal?.aborted) return abort();
        if (this.layoutState === 'error') finish(new Error('页面排版失败，请检查文档内容或页面设置'));
        else if (this.layoutState === 'idle') finish();
      };
      const timeout = setTimeout(() => finish(new Error('等待页面排版超时')), timeoutMs);
      this.layoutListeners.add(check);
      signal?.addEventListener('abort', abort, { once: true });
      check();
    });
  }

  dispose() {
    if (!this.active) return;
    this.active = false;
    this.cancelAll();
    this.setLayoutState('disposed');
    this.layoutListeners.clear();
    if (this.scheduler.scope === this) this.scheduler.scope = null;
    this.hooks.detach?.();
  }
}

export function documentScheduler(target = globalThis.window ?? globalThis) {
  return target[SCHEDULER] ??= new DocumentScheduler();
}
