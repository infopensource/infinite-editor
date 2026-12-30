import { fields, validateBase, fail } from './manifest.js';
import { requestJSON, requestEvents } from './transport.js';
import { decodeEventStream, redactEvents } from './stream.js';
import { runClaudeProcess } from './claude_agent.js';
export class ConnectionBroker {
  #keys = new Map();
  #configs = new Map();
  constructor({ storage, native, fetcher, secrets }) { Object.assign(this, { storage, native, fetcher, secrets }); }
  async load(manifest) {
    if (!this.secrets) return;
    for (const connection of this.declarations(manifest)) {
      const id = `${manifest.id}:${connection.id}`;
      if (!this.#keys.has(id)) { try { const value = await this.secrets.get(manifest.id, connection.id, this.getConfig(manifest).bases[connection.id]); if (value) this.setKey(manifest.id, connection.id, value); } catch (error) { this.warning = error.message; } }
    }
  }
  declarations(manifest) { return manifest.connections ?? []; }
  getConfig(manifest) {
    let stored = this.#configs.get(manifest.id);
    if (!stored) try { stored = JSON.parse(this.storage?.getItem(`infinite-editor.plugin-config.${manifest.id}`) || '{}'); } catch { /* Defaults. */ }
    if (!stored || typeof stored !== 'object' || Array.isArray(stored)) stored = {};
    const settings = {};
    for (const spec of manifest.settings ?? []) {
      const value = stored.settings?.[spec.id];
      settings[spec.id] = this.validSetting(spec, value) ? value : spec.default;
    }
    const bases = {};
    for (const connection of this.declarations(manifest)) {
      try { bases[connection.id] = validateBase(stored.bases?.[connection.id] ?? connection.defaultBase); }
      catch { bases[connection.id] = validateBase(connection.defaultBase); }
    }
    return { settings, bases };
  }
  validSetting(spec, value) {
    return spec.type === 'boolean' ? typeof value === 'boolean' : typeof value === 'string' && value.length <= 2000
      && (spec.type !== 'select' || spec.options.includes(value));
  }
  saveConfig(manifest, config) {
    fields(config, ['settings', 'bases']);
    if ((manifest.settings ?? []).some(spec => !this.validSetting(spec, config.settings[spec.id]))) fail('插件设置值无效');
    const expectedSettings = (manifest.settings ?? []).map(s => s.id), expectedBases = this.declarations(manifest).map(c => c.id);
    fields(config.settings, expectedSettings); fields(config.bases, expectedBases);
    for (const id of expectedBases) config.bases[id] = validateBase(config.bases[id]);
    this.#configs.set(manifest.id, structuredClone(config));
    try { this.storage?.setItem(`infinite-editor.plugin-config.${manifest.id}`, JSON.stringify(config)); }
    catch { /* A blocked/quota-limited store still permits session configuration. */ }
  }
  setKey(plugin, connection, key) {
    if (typeof key !== 'string' || key.length > 1024 || /[\r\n]/.test(key)) fail('连接密钥无效');
    this.#keys.set(`${plugin}:${connection}`, key.trim());
  }
  hasKey(plugin, connection) { return !!this.#keys.get(`${plugin}:${connection}`); }
  async configure(manifest, config, secrets = {}) {
    fields(secrets, this.declarations(manifest).map(c => c.id));
    for (const key of Object.values(secrets)) if (typeof key !== 'string' || !key.trim() || key.length > 1024 || /[\r\n]/.test(key)) fail('连接密钥无效');
    // Validate configuration before committing any secret.
    const checked = structuredClone(config);
    fields(checked, ['settings', 'bases']);
    fields(checked.settings, (manifest.settings ?? []).map(s => s.id)); fields(checked.bases, this.declarations(manifest).map(c => c.id));
    for (const spec of manifest.settings ?? []) if (!this.validSetting(spec, checked.settings[spec.id])) fail('插件设置值无效');
    for (const connection of this.declarations(manifest)) validateBase(checked.bases[connection.id]);
    const saved = { ...secrets };
    for (const connection of this.declarations(manifest)) if (!saved[connection.id] && this.#keys.has(`${manifest.id}:${connection.id}`)) saved[connection.id] = this.#keys.get(`${manifest.id}:${connection.id}`);
    for (const [id, key] of Object.entries(saved)) await this.secrets?.set(manifest.id, id, key.trim(), checked.bases[id]);
    this.saveConfig(manifest, checked);
    for (const [id, key] of Object.entries(secrets)) this.setKey(manifest.id, id, key);
    delete this.warning;
  }
  clear(plugin) { for (const key of this.#keys.keys()) if (key.startsWith(`${plugin}:`)) this.#keys.delete(key); }
  async clearSaved(manifest) { for (const connection of this.declarations(manifest)) await this.secrets?.delete(manifest.id, connection.id, this.getConfig(manifest).bases[connection.id]); await this.secrets?.deletePlugin?.(manifest.id); this.clear(manifest.id); }
  async forget(plugin, manifest) { this.clear(plugin); this.#configs.delete(plugin); if (manifest) await this.clearSaved(manifest); }
  dispose() { this.#keys.clear(); this.#configs.clear(); void this.secrets?.dispose?.(); }
  async request(manifest, args, signal, draft = null) {
    fields(args, ['connection', 'path', 'method', 'body', 'session']);
    const connection = this.declarations(manifest).find(c => c.id === args.connection);
    if (!connection || !connection.routes.some(r => r.path === args.path && r.method === args.method)) fail('插件无权访问此网络路由');
    if (args.method === 'GET' && args.body != null) fail('GET 请求不能包含正文');
    const base = validateBase(draft?.base ?? this.getConfig(manifest).bases[connection.id]);
    const key = draft?.key?.trim() || this.#keys.get(`${manifest.id}:${connection.id}`) || '';
    const response = await requestJSON({ url: `${base}${args.path}`, method: args.method, key, body: args.body,
      signal, native: this.native?.(), fetcher: this.fetcher });
    // An upstream service may reflect an Authorization value into its response.
    // The credential itself must still not cross the guest boundary.
    return key ? JSON.parse(JSON.stringify(response).split(key).join('[redacted]')) : response;
  }
  async claude(manifest, connectionId, body, callbacks) {
    const connection = this.declarations(manifest).find(c => c.id === connectionId);
    if (manifest.id !== 'infinite.ai' || !connection?.routes.some(r => r.path === '/chat/completions' && r.method === 'POST')) fail('插件无权使用 Claude Agent 连接');
    const config = this.getConfig(manifest);
    const model = config.settings.model;
    if (typeof model !== 'string' || body.model !== model.trim() || !/^(?:[\w.-]+\/)?claude-[\w.-]+$/i.test(body.model)) fail('请选择 Claude 模型');
    const key = this.#keys.get(`${manifest.id}:${connectionId}`) || '';
    if (!key) fail('请填写有效的连接密钥');
    if (JSON.stringify(body).length > 600000) fail('请求过大，请缩小处理范围');
    return runClaudeProcess(this.native?.(), { base: validateBase(config.bases[connectionId]), key }, body, callbacks);
  }
  async *stream(manifest, args, signal) {
    fields(args, ['connection', 'path', 'body', 'session']);
    const connection = this.declarations(manifest).find(c => c.id === args.connection);
    if (!connection?.routes.some(r => r.path === args.path && r.method === 'POST')) fail('插件无权访问此网络路由');
    const base = this.getConfig(manifest).bases[connection.id], key = this.#keys.get(`${manifest.id}:${connection.id}`) || '';
    const raw = requestEvents({ url: `${base}${args.path}`, key, body: args.body, signal, native: this.native?.(), fetcher: this.fetcher });
    yield* redactEvents(decodeEventStream(raw), key);
  }
}
