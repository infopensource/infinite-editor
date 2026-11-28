import { LIMITS, compareVersions, validatePackage, sha256, fail } from './manifest.js';
const KEY = 'infinite-editor.plugins.v2';
export class PluginRegistry {
  constructor(storage) {
    this.storage = storage; this.entries = new Map(); this.removed = new Set(); this.audit = [];
    this.beforeChange = () => {}; this.changed = () => {};
  }
  async load(catalog = new Map()) {
    let saved;
    try { saved = JSON.parse(this.storage?.getItem(KEY) || '{"entries":[],"removed":[]}'); }
    catch { this.warning = '插件配置损坏，已使用空配置'; return; }
    if (!saved || typeof saved !== 'object' || !Array.isArray(saved.entries) || saved.entries.length > LIMITS.plugins || !Array.isArray(saved.removed)) {
      this.warning = '插件配置无效，已使用空配置'; return;
    }
    this.removed = new Set(saved.removed.filter(id => typeof id === 'string').slice(0, 100));
    let migrated = false;
    for (const item of saved.entries) {
      try {
        let input = item.package;
        // One-time data migration only: old bytecode is never evaluated. Match
        // installed identity/capabilities against a rebuilt catalog extension.
        if (input?.formatVersion === 1) {
          const replacement = catalog.get(input.manifest?.id);
          const capabilities = m => JSON.stringify({ permissions: [...m.permissions].sort(), connections: m.connections ?? [] });
          if (!replacement || input.format !== 'infinite-plugin' || input.entry !== 'plugin.js'
            || typeof input.files?.['plugin.js'] !== 'string' || input.files['plugin.js'].length > LIMITS.sourceBytes
            || await sha256(input.files['plugin.js']) !== input.integrity?.['plugin.js']
            || capabilities(input.manifest) !== capabilities(replacement.manifest)
            || compareVersions(replacement.manifest.version, input.manifest.version) < 0) throw new Error('旧插件需要重新构建');
          input = replacement; migrated = true;
        }
        const pkg = await validatePackage(input);
        this.entries.set(pkg.manifest.id, { package: pkg, enabled: item.enabled === true,
          grants: item.enabled === true && saved.permissionsPolicy !== 1 ? [...pkg.manifest.permissions] : Array.isArray(item.grants) ? item.grants.filter(p => pkg.manifest.permissions.includes(p)) : [] });
      } catch { this.warning = '已隔离无效或不兼容的插件包'; }
    }
    if (migrated) this.save();
  }
  log(action, plugin, detail = '') {
    this.audit.push({ time: new Date().toLocaleTimeString(), plugin, action, detail });
    if (this.audit.length > 100) this.audit.shift();
  }
  save() {
    try { this.storage?.setItem(KEY, JSON.stringify({ permissionsPolicy: 1, entries: [...this.entries.values()], removed: [...this.removed] })); }
    catch { this.warning = '无法保存插件配置；本次会话仍可使用'; }
    this.changed();
  }
  async install(input, { seed = false } = {}) {
    const pkg = await validatePackage(input), id = pkg.manifest.id, old = this.entries.get(id);
    const capabilities = m => JSON.stringify({ permissions: [...m.permissions].sort(), connections: m.connections ?? [] });
    const compatible = old && capabilities(old.package.manifest) === capabilities(pkg.manifest);
    if (seed && (this.removed.has(id) || old && (compareVersions(pkg.manifest.version, old.package.manifest.version) <= 0 || !compatible))) return;
    if (old && compareVersions(pkg.manifest.version, old.package.manifest.version) <= 0) fail('更新必须使用更高的插件版本');
    if (!old && this.entries.size >= LIMITS.plugins) fail('插件安装数量已达上限');
    this.beforeChange(id);
    this.entries.set(id, { package: pkg, enabled: compatible ? old.enabled : false, grants: compatible ? [...old.grants] : [] }); this.removed.delete(id);
    this.log(old ? compatible ? '更新' : '更新，需重新启用' : '安装', id, pkg.manifest.version); this.save();
  }
  remove(id) {
    if (!this.entries.has(id)) fail('插件不存在');
    this.beforeChange(id); this.entries.delete(id); this.removed.add(id);
    this.log('卸载', id); this.save();
  }
  enable(id, enabled) {
    const entry = this.entries.get(id); if (!entry) fail('插件不存在');
    this.beforeChange(id); entry.enabled = !!enabled;
    if (enabled) entry.grants = [...entry.package.manifest.permissions];
    this.log(enabled ? '启用并授权声明的能力' : '停用', id); this.save();
  }
  grant(id, permission, allowed) {
    const entry = this.entries.get(id);
    if (!entry?.package.manifest.permissions.includes(permission)) fail('插件未声明此权限');
    this.beforeChange(id); entry.grants = entry.grants.filter(p => p !== permission);
    if (allowed) entry.grants.push(permission);
    this.log(allowed ? '授权' : '撤销权限', id, permission); this.save();
  }
  require(id, permission) {
    const entry = this.entries.get(id);
    if (!entry?.enabled) fail('插件未启用');
    if (permission && !entry.grants.includes(permission)) fail(`插件未授权：${permission}`);
    return entry;
  }
}
