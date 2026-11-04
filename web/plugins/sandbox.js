import { newQuickJSWASMModuleFromVariant } from 'quickjs-emscripten-core';
import variant from '#plugin-quickjs';
import { SDK_BOOTSTRAP } from './sdk/bootstrap.js';

// Every plugin owns a WASM module, heap, runtime and context. Guest Function /
// eval remain inside QuickJS; they cannot reach Worker/browser JavaScript.
export class QuickJSSandbox {
  static async create(options) {
    const sandbox = new QuickJSSandbox(options);
    sandbox.module = await newQuickJSWASMModuleFromVariant(variant);
    sandbox.runtime = sandbox.module.newRuntime();
    sandbox.runtime.setMemoryLimit(options.memoryLimit ?? 32 * 1024 * 1024);
    sandbox.runtime.setMaxStackSize(256 * 1024);
    sandbox.runtime.setInterruptHandler(() => sandbox.closed || performance.now() > sandbox.deadline);
    sandbox.vm = sandbox.runtime.newContext();
    const rpc = sandbox.vm.newFunction('__hostRpc', (method, args) => sandbox.bridge(method, args));
    sandbox.vm.setProp(sandbox.vm.global, '__hostRpc', rpc); rpc.dispose();
    const finish = sandbox.vm.newFunction('__finishPlugin', (id, result) => {
      const key = sandbox.vm.getNumber(id), item = sandbox.pending.get(key);
      if (!item) return;
      sandbox.pending.delete(key); clearTimeout(item.timeout);
      try {
        const raw = sandbox.vm.getString(result);
        if (raw.length > 600000) throw new Error('插件返回值过大');
        const response = JSON.parse(raw);
        response.ok ? item.resolve(response.value) : item.reject(new Error(String(response.error).slice(0, 300)));
      } catch (error) { item.reject(error); }
    });
    sandbox.vm.setProp(sandbox.vm.global, '__finishPlugin', finish); finish.dispose();
    sandbox.evaluate(`globalThis.__pluginContext = ${JSON.stringify(JSON.stringify(options.context))};`);
    sandbox.evaluate(SDK_BOOTSTRAP);
    return sandbox;
  }
  constructor({ rpc, fault = () => {}, cpuMs = 100 }) {
    this.rpc = rpc; this.fault = fault; this.cpuMs = cpuMs; this.deadline = Infinity;
    this.pending = new Map(); this.deferred = new Set(); this.sequence = 0; this.closed = false;
  }
  evaluate(source) {
    if (this.closed) throw new Error('插件运行时已关闭');
    this.deadline = performance.now() + this.cpuMs;
    const result = this.vm.evalCode(source, 'plugin.js');
    if (result.error) {
      const detail = this.vm.dump(result.error); result.error.dispose();
      throw new Error(detail?.message || '插件执行失败');
    }
    result.value.dispose();
  }
  bridge(methodHandle, argsHandle) {
    const method = this.vm.getString(methodHandle), raw = this.vm.getString(argsHandle);
    if (raw.length > 600000 || method.length > 80 || this.deferred.size >= 16) throw this.vm.newError('插件请求过大或并发过多');
    const deferred = this.vm.newPromise(); this.deferred.add(deferred);
    Promise.resolve().then(() => this.rpc(method, JSON.parse(raw))).then(
      value => this.settle(deferred, true, value),
      error => this.settle(deferred, false, String(error?.message || '宿主调用失败').slice(0, 300)),
    );
    return deferred.handle;
  }
  settle(deferred, ok, value) {
    if (this.closed || !deferred.alive) return;
    this.deferred.delete(deferred);
    try {
      const raw = JSON.stringify(value ?? null);
      if (raw.length > 2 * 1024 * 1024) throw new Error('宿主响应过大');
      const handle = ok ? this.vm.newString(raw) : this.vm.newError(value);
      ok ? deferred.resolve(handle) : deferred.reject(handle);
      handle.dispose(); this.pump();
    } catch (error) { this.fail(error); }
  }
  pump() {
    if (this.closed) return;
    this.deadline = performance.now() + this.cpuMs;
    let jobs = 0;
    while (this.runtime.hasPendingJob()) {
      const result = this.runtime.executePendingJobs(100);
      if (result.error) {
        const detail = this.vm.dump(result.error); result.error.dispose();
        throw new Error(detail?.message || '插件异步执行失败');
      }
      jobs += result.value;
      if (jobs > 1000 || performance.now() > this.deadline) throw new Error('插件超过 CPU 执行限制');
    }
  }
  async start(source) {
    this.evaluate(source);
    return this.expression('InfinitePluginModule.activate(infinite)');
  }
  invoke(kind, id, payload = null) {
    return this.expression(`__dispatchPlugin(${JSON.stringify(kind)}, ${JSON.stringify(id)}, ${JSON.stringify(payload)})`);
  }
  expression(expression, timeoutMs = 900000) {
    if (this.closed) return Promise.reject(new Error('插件运行时已关闭'));
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => this.fail(new Error('插件任务超时')), timeoutMs);
      this.pending.set(id, { resolve, reject, timeout });
      try {
        this.evaluate(`Promise.resolve().then(() => (${expression})).then(
          value => __finishPlugin(${id}, JSON.stringify({ok:true,value:value??null})),
          error => __finishPlugin(${id}, JSON.stringify({ok:false,error:String(error?.message||error)}))
        );`);
        this.pump();
      } catch (error) { this.fail(error); }
    });
  }
  fail(error) { this.fault(error); this.dispose(error); }
  dispose(error = new Error('插件任务已取消')) {
    if (this.closed) return;
    this.closed = true;
    for (const item of this.pending.values()) { clearTimeout(item.timeout); item.reject(error); }
    this.pending.clear();
    for (const deferred of this.deferred) if (deferred.alive) deferred.dispose();
    this.deferred.clear();
    this.vm?.dispose(); this.runtime?.dispose();
  }
}
