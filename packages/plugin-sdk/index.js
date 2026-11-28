export * from './types.js';
// The loader supplies these namespaces per extension. Importing this file in a
// standalone Node process deliberately does not fabricate an editor instance.
const unavailable = new Proxy({}, { get(_target, key) { throw new Error(`接口 ${String(key)} 需要在 Infinite Editor 插件宿主中使用`); } });
export const commands = unavailable, window = unavailable, workspace = unavailable,
  extensions = unavailable, dom = unavailable, document = unavailable, network = unavailable,
  ui = unavailable, settings = unavailable, storage = unavailable, events = unavailable,
  files = unavailable, changes = unavailable, attachments = unavailable, process = unavailable, context = unavailable, env = unavailable;
export { unavailable as package };
