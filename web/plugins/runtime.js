// Registry/management work before the execution engine is loaded. Cancelling
// activation while its asset is in flight must not create a late Worker.
export class LazyWorkerRuntime {
  constructor({ loadWorkerURL, ...options }) { this.loadWorkerURL = loadWorkerURL; this.options = options; }
  async start(source, context) {
    const workerURL = await this.loadWorkerURL();
    if (this.closed) throw new Error('插件激活已取消');
    this.inner = new WorkerRuntime({ workerURL, ...this.options });
    return this.inner.start(source, context);
  }
  invoke(...args) { return this.inner.invoke(...args); }
  dispose(error) { this.closed = true; this.inner?.dispose(error); }
}

export class WorkerRuntime {
  constructor({ workerURL, rpc, fault }) {
    this.worker = new Worker(workerURL); this.rpc = rpc; this.fault = fault; this.pending = new Map(); this.sequence = 0;
    this.worker.onmessage = ({ data }) => {
      if (this.closed) return;
      if (data.type === 'rpc') {
        Promise.resolve().then(() => rpc(data.method, data.args)).then(
          value => { if (!this.closed) this.worker.postMessage({ type: 'reply', id: data.id, value }); },
          error => { if (!this.closed) this.worker.postMessage({ type: 'reply', id: data.id, error: String(error?.message || '宿主调用失败').slice(0, 300) }); },
        );
      } else if (data.type === 'fatal') this.fail(new Error(data.error));
      else if (data.type === 'result') {
        const item = this.pending.get(data.id); if (!item) return;
        clearTimeout(item.timeout); this.pending.delete(data.id);
        data.error ? item.reject(new Error(data.error)) : item.resolve(data.value);
      }
    };
    this.worker.onerror = event => { event.preventDefault(); this.fail(new Error(`插件运行时失败：${String(event.message).slice(0, 200)}`)); };
  }
  send(data, timeoutMs = 905000) {
    if (this.closed) return Promise.reject(new Error('插件运行时已关闭'));
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => this.fail(new Error('插件任务超时')), timeoutMs);
      this.pending.set(id, { resolve, reject, timeout }); this.worker.postMessage({ ...data, id });
    });
  }
  start(source, context) { return this.send({ type: 'start', source, context }, 15000); }
  invoke(kind, name, payload) { return this.send({ type: 'invoke', kind, name, payload }); }
  fail(error) { this.dispose(error); this.fault(error); }
  dispose(error = new Error('插件任务已取消')) {
    if (this.closed) return; this.closed = true;
    for (const item of this.pending.values()) { clearTimeout(item.timeout); item.reject(error); }
    this.pending.clear();
    this.worker.postMessage({ type: 'stop' });
    const worker = this.worker; setTimeout(() => worker.terminate(), 100);
  }
}
