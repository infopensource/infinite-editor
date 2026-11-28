export const CONTRIBUTION_ICONS = Object.freeze(['puzzle', 'sparkles', 'chart', 'list']);
export const API_VERSION = '1.9.0';
export const PERMISSIONS = Object.freeze(['document.read', 'document.propose', 'network', 'storage', 'files.read', 'files.write', 'package.read', 'package.write']);
export const LIMITS = Object.freeze({ packageBytes: 768000, sourceBytes: 256000, plugins: 32, rpcBytes: 600000, uiNodes: 250 });
const ID = /^[a-z][a-z0-9-]{1,31}\.[a-z][a-z0-9.-]{1,63}$/;
const LOCAL = /^[a-z][a-z0-9-]{0,47}$/;
export function fail(message) { throw new Error(message); }
export function fields(value, allowed) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(k => !allowed.includes(k))) fail('无效对象或未知字段');
}
export function text(value, max = 500) { return typeof value === 'string' && value.length > 0 && value.length <= max; }
export function version(value) {
  if (typeof value !== 'string' || !/^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(value)) fail('版本必须为 major.minor.patch');
  return value.split('.').map(Number);
}
export function compareVersions(a, b) {
  const av = version(a), bv = version(b);
  for (let i = 0; i < 3; i++) if (av[i] !== bv[i]) return Math.sign(av[i] - bv[i]);
  return 0;
}
function unique(items, validate, max) {
  if (!Array.isArray(items) || items.length > max) fail('贡献声明数量无效');
  const seen = new Set();
  for (const item of items) { validate(item); if (seen.has(item.id)) fail('贡献标识重复'); seen.add(item.id); }
}
export function validateManifest(m) {
  fields(m, ['apiVersion', 'id', 'name', 'version', 'description', 'engines', 'permissions', 'commands', 'panels', 'settings', 'connections']);
  if (m.apiVersion !== 1 || !ID.test(m.id) || !text(m.name, 80) || !text(m.description, 500)) fail('插件清单格式无效');
  version(m.version);
  fields(m.engines, ['infinite']);
  if (typeof m.engines.infinite !== 'string' || !m.engines.infinite.startsWith('^')) fail('需要声明兼容的宿主 API 版本');
  const minimum = m.engines.infinite.slice(1);
  if (version(minimum)[0] !== version(API_VERSION)[0] || compareVersions(API_VERSION, minimum) < 0) fail('此插件与当前宿主 API 不兼容');
  if (!Array.isArray(m.permissions) || new Set(m.permissions).size !== m.permissions.length || m.permissions.some(p => !PERMISSIONS.includes(p))) fail('未知或重复权限');
  const checkPermissions = permissions => {
    if (!Array.isArray(permissions) || permissions.some(p => !m.permissions.includes(p))) fail('命令引用了未声明权限');
  };
  unique(m.panels ?? [], p => {
    fields(p, ['id', 'title', 'modes', 'icon']);
    if (!LOCAL.test(p.id) || !text(p.title, 80)) fail('侧栏声明无效');
    if (p.icon != null && !CONTRIBUTION_ICONS.includes(p.icon)) fail('未知侧栏图标');
    unique(p.modes ?? [{ id: 'read', title: '只读', access: 'read' }], mode => {
      fields(mode, ['id', 'title', 'access']);
      if (!LOCAL.test(mode.id) || !text(mode.title, 50) || !['read', 'propose'].includes(mode.access)
        || (mode.access === 'propose' && !['document.propose', 'package.write', 'files.write'].some(permission => m.permissions.includes(permission)))) fail('侧栏访问模式无效');
    }, 4);
    if (p.modes && (!p.modes.length || p.modes[0].access !== 'read')) fail('侧栏默认模式必须为只读');
  }, 8);
  unique(m.commands ?? [], c => {
    fields(c, ['id', 'title', 'permissions', 'panel', 'locations']);
    if (!LOCAL.test(c.id) || !text(c.title, 80)) fail('命令声明无效');
    checkPermissions(c.permissions ?? []);
    if (c.panel && !(m.panels ?? []).some(p => p.id === c.panel)) fail('命令侧栏不存在');
    if (c.locations && (!Array.isArray(c.locations) || c.locations.some(p => !['menu', 'toolbar', 'sidebar'].includes(p)))) fail('未知菜单位置');
  }, 32);
  unique(m.settings ?? [], s => {
    fields(s, ['id', 'title', 'type', 'default', 'options']);
    if (!LOCAL.test(s.id) || !text(s.title, 80) || !['string', 'boolean', 'select'].includes(s.type)) fail('设置声明无效');
    if (s.type === 'boolean' ? typeof s.default !== 'boolean' : typeof s.default !== 'string' || s.default.length > 2000) fail('设置默认值无效');
    if (s.type === 'select' && (!Array.isArray(s.options) || !s.options.length || s.options.length > 30
      || s.options.some(v => !text(v, 100)) || !s.options.includes(s.default))) fail('设置选项无效');
  }, 24);
  unique(m.connections ?? [], c => {
    fields(c, ['id', 'title', 'defaultBase', 'routes']);
    if (!m.permissions.includes('network') || !LOCAL.test(c.id) || !text(c.title, 80)) fail('网络连接声明无效');
    validateBase(c.defaultBase);
    if (!Array.isArray(c.routes) || !c.routes.length || c.routes.length > 16) fail('网络路由数量无效');
    for (const route of c.routes) {
      fields(route, ['path', 'method']);
      if (!/^\/[a-zA-Z0-9/_-]{1,100}$/.test(route.path) || route.path.includes('..') || !['GET', 'POST'].includes(route.method)) fail('网络路由无效');
    }
  }, 4);
  return structuredClone(m);
}
export function validateBase(value) {
  let url;
  try { url = new URL(value); } catch { fail('连接地址无效'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) fail('连接地址必须为不含凭据和查询参数的 HTTPS 地址');
  return url.href.replace(/\/+$/, '');
}
export async function sha256(source) {
  const hash = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(source));
  return [...new Uint8Array(hash)].map(n => n.toString(16).padStart(2, '0')).join('');
}
export async function validatePackage(input) {
  if (JSON.stringify(input).length > LIMITS.packageBytes) fail('插件包超过大小限制');
  fields(input, ['format', 'formatVersion', 'manifest', 'entry', 'files', 'integrity']);
  if (input.format !== 'infinite-plugin' || input.formatVersion !== 1 || input.entry !== 'plugin.js') fail('不支持的插件包格式');
  const manifest = validateManifest(input.manifest);
  fields(input.files, ['plugin.js']); fields(input.integrity, ['plugin.js']);
  if (!text(input.files['plugin.js'], LIMITS.sourceBytes) || !/^[a-f0-9]{64}$/.test(input.integrity['plugin.js'])) fail('插件入口或校验值无效');
  if (await sha256(input.files['plugin.js']) !== input.integrity['plugin.js']) fail('插件包完整性校验失败');
  return { ...structuredClone(input), manifest };
}
