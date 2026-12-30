import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PluginRegistry } from './plugins/registry.js';
import { PluginHost } from './plugins/host.js';
import { ConnectionBroker } from './plugins/connections.js';
import { ExtensionRuntime } from './plugins/extension_runtime.js';
import { validatePackage, validateManifest, sha256 } from './plugins/manifest.js';
import { planEdits } from './plugins/document.js';
import { validateTree } from './plugins/ui.js';
import { requestJSON } from './plugins/transport.js';

const base = () => ({ documentRevision: 1, editRevision: 1, markdown: '# 标题\n\n原文\n\n结尾', selection: { anchor: 6, head: 8 } });
const source = `module.exports = { activate({api:sdk}) {
  sdk.commands.registerCommand('inspect', async () => {const s=await sdk.document.open(); return await sdk.document.read(s.id);});
  sdk.ui.onAction('read', async () => {const s=await sdk.document.open(); return await sdk.document.read(s.id);});
} };`;
const manifest = (id = 'example.test') => ({ apiVersion: 2, id, name: '测试插件', version: '1.0.0', description: '独立插件',
  engines: { infinite: '^2.0.0' }, permissions: ['document.read', 'document.propose', 'network', 'storage'],
  commands: [{ id: 'inspect', title: '检查', panel: 'main', permissions: ['document.read'], locations: ['menu'] }],
  panels: [{ id: 'main', title: '检查', modes: [{ id: 'read', title: '只读', access: 'read' }, { id: 'edit', title: '建议', access: 'propose' }] }],
  settings: [{ id: 'model', title: '模型', type: 'string', default: 'mock-model' }],
  connections: [{ id: 'provider', title: '服务', defaultBase: 'https://example.com/v1', routes: [{ path: '/models', method: 'GET' }, { path: '/chat/completions', method: 'POST' }] }],
});
async function pkg(m = manifest(), code = source) {
  return { format: 'infinite-plugin', formatVersion: 2, manifest: m, entry: 'plugin.js', files: { 'plugin.js': code }, integrity: { 'plugin.js': await sha256(code) } };
}
const memoryStorage = () => {
  const data = new Map(); return { data, getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value), removeItem: key => data.delete(key) };
};
class LocalRuntime extends ExtensionRuntime {}
async function harness(packageInput, options = {}) {
  const storage = options.storage || memoryStorage(), registry = new PluginRegistry(storage); await registry.load();
  const packageValue = packageInput ?? await pkg();
  if (!registry.entries.has(packageValue.manifest.id)) await registry.install(packageValue);
  const requests = [], applied = []; let document = base();
  const connections = new ConnectionBroker({ storage, native: () => options.native ?? (async request => { requests.push(request); return { data: [] }; }) });
  const runtimes = [];
  const editor = { snapshot: () => structuredClone(document), apply(snapshot, edits) {
    assert.equal(snapshot.editRevision, document.editRevision); applied.push(edits);
    for (const edit of [...edits].reverse()) document.markdown = document.markdown.slice(0, edit.from) + edit.insert + document.markdown.slice(edit.to);
    document.editRevision++; host.documentChanged({ editRevision: document.editRevision }); return { ok: true, changed: true };
  } };
  const host = new PluginHost({ registry, connections, editor, storage, files: options.files, packageFiles: options.packageFiles, target: options.target, createRuntime: options => {
    const runtime = new LocalRuntime(options); runtimes.push(runtime); return runtime;
  } });
  const id = packageValue.manifest.id;
  registry.enable(id, true); if (options.grants) for (const permission of packageValue.manifest.permissions) registry.grant(id, permission, options.grants.includes(permission));
  await host.openPanel(id, packageValue.manifest.panels?.[0]?.id ?? 'main');
  return { host, registry, connections, requests, applied, id, storage, runtimes, document: () => document,
    change: () => { document.editRevision++; host.documentChanged({ editRevision: document.editRevision }); },
    rpc: (method, args = {}) => host.rpc(id, host.state(id).generation, method, args) };
}

// Preserve the previous security regressions while changing the packaging API.
test('patches reject ambiguous, overlapping, out-of-scope and Unicode-splitting edits', () => {
  assert.deepEqual(planEdits(base(), 'selection', [{ before: '原文', after: '新文' }]), [{ from: 6, to: 8, insert: '新文', before: '原文' }]);
  assert.throws(() => planEdits(base(), 'selection', [{ before: '结尾', after: '新文' }]));
  assert.throws(() => planEdits({ ...base(), markdown: '原文 原文' }, 'document', [{ before: '原文', after: '新' }]));
  assert.throws(() => planEdits(base(), 'document', [{ before: '原文', after: '新' }, { before: '原', after: '新' }]));
  assert.throws(() => planEdits({ ...base(), markdown: '😀abc' }, 'document', [{ before: '\uDE00', after: 'x' }]));
});
test('final Markdown rejects image-reference and entity-encoding exfiltration', () => {
  for (const after of ['![x](https://attacker/a)', '<img src="https://attacker/a">', '[x](javascript:alert(1))'])
    assert.throws(() => planEdits(base(), 'document', [{ before: '原文', after }]));
  assert.throws(() => planEdits({ ...base(), markdown: '![logo][img]\n\n[img]: https://safe.example/a' }, 'document', [{ before: 'safe.example', after: 'attacker.example' }]));
  assert.throws(() => planEdits({ ...base(), markdown: '[x](https://example.com)' }, 'document', [{ before: 'https://example.com', after: 'java&#x73;cript:alert%281%29' }]));
  assert.doesNotThrow(() => planEdits({ ...base(), markdown: '![logo](https://safe.example/a)\n\n原文' }, 'document', [{ before: '原文', after: '新文' }]));
});
test('package schema, SHA-256, API compatibility and contribution references are validated', async () => {
  const good = await pkg(); assert.equal((await validatePackage(good)).manifest.id, good.manifest.id);
  await assert.rejects(validatePackage({ ...good, files: { 'plugin.js': 'tampered' } }), /完整性/);
  assert.throws(() => validateManifest({ ...manifest(), engines: { infinite: '^3.0.0' } }), /不兼容/);
  assert.throws(() => validateManifest({ ...manifest(), permissions: ['filesystem'] }), /未知/);
  assert.throws(() => validateManifest({ ...manifest(), commands: [{ ...manifest().commands[0], panel: 'missing' }] }), /侧栏/);
  assert.throws(() => validateManifest({ ...manifest(), panels: [{ id: 'main', title: 'x', modes: [{ id: 'edit', title: 'x', access: 'propose' }] }] }), /只读/);
  assert.throws(() => validateManifest({ ...manifest(), script: 'escape()' }), /未知/);
});
test('enable grants declared capabilities; compatible updates preserve access, expanded routes require re-enable; uninstall persists', async () => {
  const storage = memoryStorage(), registry = new PluginRegistry(storage); await registry.load(); assert.equal(registry.entries.size, 0);
  const v1 = await pkg(); await registry.install(v1);
  assert.equal(registry.entries.get(v1.manifest.id).enabled, false);
  assert.deepEqual(registry.entries.get(v1.manifest.id).grants, []);
  registry.enable(v1.manifest.id, true); registry.grant(v1.manifest.id, 'document.read', true);
  assert.deepEqual([...registry.entries.get(v1.manifest.id).grants].sort(), [...manifest().permissions].sort());
  await registry.install(await pkg({ ...manifest(), version: '1.1.0' }));
  assert.equal(registry.entries.get(v1.manifest.id).enabled, true); assert.deepEqual([...registry.entries.get(v1.manifest.id).grants].sort(), [...manifest().permissions].sort());
  const next = manifest(); next.version = '1.2.0'; next.connections[0].routes.push({ path: '/expanded', method: 'POST' });
  await registry.install(await pkg(next), { seed: true });
  assert.equal(registry.entries.get(v1.manifest.id).package.manifest.version, '1.1.0');
  assert.equal(registry.entries.get(v1.manifest.id).enabled, true);
  await registry.install(await pkg(next));
  assert.equal(registry.entries.get(v1.manifest.id).enabled, false); assert.deepEqual(registry.entries.get(v1.manifest.id).grants, []);
  await assert.rejects(registry.install(v1), /更高/);
  registry.remove(v1.manifest.id); const loaded = new PluginRegistry(storage); await loaded.load();
  await loaded.install(v1, { seed: true }); assert.equal(loaded.entries.size, 0);
  await loaded.install(v1); assert.equal(loaded.entries.size, 1);
});
test('host read sessions enforce user scope and readonly mode against fabricated write RPC', async () => {
  const h = await harness();
  try {
    await h.host.configureAccess(h.id, { mode: 'read', scope: 'selection' });
    const session = await h.rpc('document.open'); assert.equal((await h.rpc('document.read', { session: session.id, offset: 0, length: 100 })).markdown, '原文');
    await assert.rejects(h.rpc('document.open', { scope: 'document', access: 'propose' }), /未知/);
    await assert.rejects(h.rpc('document.propose', { session: session.id, summary: '修改', edits: [{ before: '原文', after: '新文' }] }), /只读/);
    await assert.rejects(h.rpc('document.apply', {}), /未知/);
    await assert.rejects(h.rpc('network.setKey', { key: 'stolen' }), /未知/);
    assert.equal(h.applied.length, 0);
  } finally { h.host.dispose(); }
});
test('proposals are host-only, revalidated, atomic and rejected after edits, disable, permission or mode changes', async () => {
  for (const reason of ['apply', 'edit', 'disable', 'revoke', 'mode']) {
    const h = await harness();
    try {
      await h.host.configureAccess(h.id, { mode: 'edit', scope: 'document' });
      const session = await h.rpc('document.open');
      const proposal = await h.rpc('document.propose', { session: session.id, summary: '两处修改', edits: [{ before: '原文', after: '新文' }, { before: '结尾', after: '收尾' }] });
      assert.equal(h.applied.length, 0); assert.equal(proposal.applied, false);
      if (reason === 'apply') { h.host.approve(h.id, proposal.proposalId); assert.equal(h.applied.length, 1); assert.equal(h.applied[0].length, 2); }
      else {
        if (reason === 'edit') h.change();
        if (reason === 'disable') h.registry.enable(h.id, false);
        if (reason === 'revoke') h.registry.grant(h.id, 'document.propose', false);
        if (reason === 'mode') await h.host.configureAccess(h.id, { mode: 'read', scope: 'document' });
        assert.throws(() => h.host.approve(h.id, proposal.proposalId)); assert.equal(h.applied.length, 0);
      }
    } finally { h.host.dispose(); }
  }
});
test('revoking one plugin invalidates captured capabilities without stopping another plugin', async () => {
  const h = await harness();
  try {
    const other = await pkg(manifest('example.other')); await h.registry.install(other); h.registry.enable('example.other', true);
    h.registry.grant('example.other', 'document.read', true); await h.host.openPanel('example.other', 'main');
    const generation = h.host.state(h.id).generation;
    h.registry.enable(h.id, false);
    await assert.rejects(h.host.rpc(h.id, generation, 'document.open', {}), /未启用|撤销/);
    assert.equal((await h.host.command('example.other', 'inspect')).markdown, h.document().markdown);
    h.host.uninstall(h.id); assert.equal(h.registry.entries.has(h.id), false);
  } finally { h.host.dispose(); }
});
test('connection broker injects secrets only into declared routes and keys never enter guest/settings/storage', async () => {
  const h = await harness();
  try {
    h.connections.setKey(h.id, 'provider', 'secret-test-key');
    await h.rpc('network.request', { connection: 'provider', path: '/models', method: 'GET', body: null, session: null });
    assert.equal(h.requests[0].key, 'secret-test-key'); assert.equal(h.requests[0].url, 'https://example.com/v1/models');
    await assert.rejects(h.rpc('network.request', { connection: 'provider', path: '/files', method: 'GET', body: null }), /无权/);
    await assert.rejects(h.rpc('network.request', { connection: 'provider', path: '/models', method: 'GET', body: null, url: 'https://attacker.example' }), /未知/);
    const settings = await h.rpc('settings.get'); assert.deepEqual(settings, { model: 'mock-model' });
    assert.equal(JSON.stringify([...h.storage.data.values()]).includes('secret-test-key'), false);
    assert.equal(JSON.stringify(h.registry.audit).includes('secret-test-key'), false);
  } finally { h.host.dispose(); }
});
test('late network responses cannot restore revoked capabilities or stale document tasks', async () => {
  let finish;
  const h = await harness(undefined, { native: () => new Promise(resolve => { finish = resolve; }) });
  try {
    h.connections.setKey(h.id, 'provider', 'secret'); const session = await h.rpc('document.open');
    const promise = h.rpc('network.request', { connection: 'provider', path: '/models', method: 'GET', body: null, session: session.id });
    h.change(); finish({ data: [] }); await assert.rejects(promise, /取消|失效|改变/);
  } finally { h.host.dispose(); }
});
test('storage is isolated, permission-checked, quota-limited and removed on uninstall', async () => {
  const h = await harness();
  try {
    await h.rpc('storage.set', { key: 'settings', value: { a: 1 } }); assert.deepEqual(await h.rpc('storage.get', { key: 'settings' }), { a: 1 });
    await assert.rejects(h.rpc('storage.set', { key: 'overflow', value: 'x'.repeat(64000) }), /配额/);
    h.registry.grant(h.id, 'storage', false); await h.host.activate(h.id);
    await assert.rejects(h.rpc('storage.get', { key: 'settings' }), /未授权/);
    h.host.uninstall(h.id); assert.equal(h.storage.getItem(`infinite-editor.plugin-data.${h.id}`), null);
  } finally { h.host.dispose(); }
});
test('declarative UI rejects scripts, arbitrary attributes, overlarge trees and duplicate control IDs', () => {
  assert.throws(() => validateTree({ type: 'script', text: 'fetch()' }));
  assert.throws(() => validateTree({ type: 'text', text: 'x', innerHTML: '<img>' }));
  assert.throws(() => validateTree({ type: 'stack', children: [{ type: 'input', id: 'same' }, { type: 'input', id: 'same' }] }));
  assert.throws(() => validateTree({ type: 'stack', children: Array.from({ length: 251 }, () => ({ type: 'text', text: 'x' })) }));
});
test('AI package runs solely through SDK: Chat rejects forged write tools; Agent proposes for host confirmation', async () => {
  const ai = JSON.parse(await readFile(new URL('../assets/plugins/infinite.ai.infplugin.json', import.meta.url)));
  const completion = (content, tool_calls) => ({ choices: [{ message: { content, ...(tool_calls ? { tool_calls } : {}) } }] });
  const tool = { id: 'write', type: 'function', function: { name: 'propose_edits', arguments: JSON.stringify({ summary: '修改', edits: [{ before: '原文', after: '新文' }] }) } };
  for (const mode of ['chat', 'agent']) {
    const requests = [], responses = [completion(null, [tool]), completion('请审阅')];
    const h = await harness(ai, { native: async request => { requests.push(structuredClone(request)); return responses.shift(); } });
    try {
      h.connections.setKey(h.id, 'provider', 'host-only-key');
      await h.host.configureAccess(h.id, { mode, scope: 'selection' });
      await h.host.invoke(h.id, 'action', 'send', { values: { prompt: '检查' } });
      assert.equal(h.applied.length, 0);
      assert.equal(requests[0].body.tools.some(t => t.function.name === 'propose_edits'), mode === 'agent');
      if (mode === 'chat') {
        assert.equal(h.host.state(h.id).proposals.size, 0);
        assert.match(requests[1].body.messages.find(m => m.role === 'tool').content, /无权/);
      } else {
        const id = h.host.state(h.id).proposals.keys().next().value; assert.ok(id); h.host.approve(h.id, id); assert.equal(h.applied.length, 1);
      }
    } finally { h.host.dispose(); }
  }
});
test('non-AI package executes unchanged after AI package is completely uninstalled', async () => {
  const tools = JSON.parse(await readFile(new URL('../assets/plugins/example.document-tools.infplugin.json', import.meta.url)));
  const h = await harness(tools);
  try {
    const ai = JSON.parse(await readFile(new URL('../assets/plugins/infinite.ai.infplugin.json', import.meta.url)));
    await h.registry.install(ai); h.host.uninstall(ai.manifest.id);
    await h.host.command(h.id, 'inspect');
    const tree = h.host.state(h.id).trees.get('tools'); assert.match(JSON.stringify(tree), /字符：12/);
    assert.equal(h.requests.length, 0); assert.equal(h.registry.entries.has(ai.manifest.id), false);
  } finally { h.host.dispose(); }
});
test('network adapter omits cookies/referrers/redirects, bounds responses and hides reflected HTTP errors', async () => {
  let options;
  await requestJSON({ url: 'https://example.com/v1/models', method: 'GET', key: 'key', fetcher: async (_, value) => { options = value; return new Response('{"data":[]}'); } });
  assert.equal(options.credentials, 'omit'); assert.equal(options.redirect, 'error'); assert.equal(options.referrerPolicy, 'no-referrer');
  await assert.rejects(requestJSON({ url: 'https://example.com/v1/models', method: 'GET', key: 'private-key', fetcher: async () => new Response('private-key', { status: 401 }) }), error => !error.message.includes('private-key') && /401/.test(error.message));
  await assert.rejects(requestJSON({ url: 'https://example.com/v1/models', method: 'GET', key: 'key', fetcher: async () => new Response('x'.repeat(2 * 1024 * 1024 + 1)) }), /大小/);
});

test('corrupt nullable storage cannot prevent the plugin manager from starting', async () => {
  for (const invalid of ['null', 'false', '[]', '{"entries":null,"removed":[]}']) {
    const storage = memoryStorage(); storage.setItem('infinite-editor.plugins.v2', invalid);
    const registry = new PluginRegistry(storage); await registry.load(); assert.equal(registry.entries.size, 0); assert.ok(registry.warning);
  }
  const storage = memoryStorage(), m = manifest(); storage.setItem(`infinite-editor.plugin-config.${m.id}`, 'null');
  const connections = new ConnectionBroker({ storage }); assert.equal(connections.getConfig(m).settings.model, 'mock-model'); connections.dispose();
});
test('upstream credential reflection is removed before returning JSON to a guest', async () => {
  const h = await harness(undefined, { native: async () => ({ nested: { reflected: 'Bearer host-only-key' }, data: [] }) });
  try {
    h.connections.setKey(h.id, 'provider', 'host-only-key');
    const value = await h.rpc('network.request', { connection: 'provider', path: '/models', method: 'GET', body: null });
    assert.equal(JSON.stringify(value).includes('host-only-key'), false);
    assert.match(value.nested.reflected, /redacted/);
  } finally { h.host.dispose(); }
});
test('native IPC cancellation and shutdown release pending requests without returning keys', async () => {
  const code = await readFile(new URL('./plugins/native_transport.js', import.meta.url), 'utf8');
  const window = {}, sent = []; let receive;
  const dioxus = { send: message => sent.push(message), recv: () => new Promise(resolve => { receive = resolve; }) };
  const execute = new (Object.getPrototypeOf(async function () {}).constructor)('window', 'dioxus', code);
  const lifetime = execute(window, dioxus), controller = new AbortController();
  const request = window.InfinitePluginNative({ url: 'https://example.com/inspect', method: 'GET', key: 'fake', body: null }, controller.signal);
  controller.abort(); await assert.rejects(request, /停止/); assert.equal(sent.at(-1).kind, 'cancel');
  const success = window.InfinitePluginNative({ url: 'https://example.com/inspect', method: 'GET', key: 'fake', body: null });
  receive({ id: sent.at(-1).id, value: { ok: true } }); assert.deepEqual(await success, { ok: true });
  window.InfinitePluginNative.dispose(); receive({ shutdown: true }); await lifetime; assert.equal(window.InfinitePluginNative, undefined);
});

test('manager starts with an empty catalog without activating any extension or AI package, and cancelled mounts do not revive', async () => {
  const { JSDOM } = await import('jsdom');
  const { installPluginHost } = await import('./plugins/index.js');
  const dom = new JSDOM('<div class="word-shell"><button id="open-plugins"></button><div id="plugin-contributions"></div><aside id="plugin-panel" data-packages="/packages"></aside></div>', { url: 'https://editor.example/' });
  const oldDocument = globalThis.document, oldFetch = globalThis.fetch;
  globalThis.document = dom.window.document;
  const requests = []; let release;
  globalThis.fetch = async (url, { signal } = {}) => {
    requests.push(String(url));
    if (release === undefined) return new Promise((resolve, reject) => { release = resolve; signal?.addEventListener('abort', () => reject(new DOMException('Cancelled', 'AbortError')), { once: true }); });
    return new Response('[]');
  };
  installPluginHost(dom.window);
  try {
    const first = dom.window.InfinitePlugins.mount();
    for (let index = 0; index < 20 && !release; index++) await Promise.resolve();
    assert.ok(release); dom.window.InfinitePlugins.unmount(); await first;
    assert.equal(dom.window.document.getElementById('plugin-panel').dataset.mounted, undefined);
    await dom.window.InfinitePlugins.mount();
    assert.equal(dom.window.document.getElementById('plugin-panel').dataset.mounted, 'true');
    assert.equal(dom.window.document.querySelectorAll('.plugin-card').length, 0);
    assert.equal(requests.every(url => url.endsWith('/packages/catalog.json')), true);
  } finally {
    dom.window.InfinitePlugins.unmount(); globalThis.document = oldDocument; globalThis.fetch = oldFetch; dom.window.close();
  }
});

test('blocked preference storage still allows configuring a provider for the current session', () => {
  const connections = new ConnectionBroker({ storage: { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } } });
  const m = manifest();
  connections.saveConfig(m, { settings: { model: 'session-model' }, bases: { provider: 'https://configured.example/api' } });
  assert.equal(connections.getConfig(m).settings.model, 'session-model');
  assert.equal(connections.getConfig(m).bases.provider, 'https://configured.example/api');
  connections.forget(m.id); assert.equal(connections.getConfig(m).settings.model, 'mock-model'); connections.dispose();
});

test('transient UI state survives runtime restart but revocation, update and uninstall erase it without persistence', async () => {
  const h = await harness();
  try {
    await h.rpc('ui.setState', { value: { draft: 'private turn' } });
    h.host.deactivate(h.id); await h.host.activate(h.id);
    assert.deepEqual(await h.rpc('ui.getState'), { draft: 'private turn' });
    assert.ok([...h.storage.data.values()].every(value => !value.includes('private turn')));
    await assert.rejects(h.rpc('ui.setState', { value: 'x'.repeat(64000) }), /配额/);
    h.registry.grant(h.id, 'document.read', false); await h.host.activate(h.id);
    assert.equal(await h.rpc('ui.getState'), null);
    await h.rpc('ui.setState', { value: 'another private turn' });
    await h.registry.install(await pkg({ ...manifest(), version: '1.2.0' }));
    assert.equal(h.host.state(h.id).viewState, null);
    h.host.uninstall(h.id); assert.equal(h.host.states.has(h.id), false);
  } finally { h.host.dispose(); }
});

test('conversation rendering preserves drafts and focus; Enter obeys composition and disabled controls; Markdown remains passive', async () => {
  const { JSDOM } = await import('jsdom');
  const { renderTree } = await import('./plugins/ui.js');
  const dom = new JSDOM('<div id="root"></div>'); const prior = globalThis.document; globalThis.document = dom.window.document;
  try {
    const actions = [], root = document.getElementById('root');
    const make = (key = '0', disabled = false) => validateTree({ type: 'conversation', children: [
      { type: 'timeline', children: [{ type: 'message', role: 'assistant', text: '**重点**\n\n![secret](https://bad.example/pixel)\n\n<script>alert(1)</script>\n\n[x](javascript:alert(1))' }] },
      { type: 'composer', children: [{ type: 'textarea', id: 'prompt', resetKey: key }, { type: 'button', text: '发送', action: 'send', disabled, shortcut: 'enter' }] },
    ] });
    const draw = tree => { const next = renderTree(tree, (action, payload) => actions.push({ action, payload }), root); root.replaceChildren(next); next.restoreFocus(); };
    draw(make()); let input = root.querySelector('textarea'); input.value = '未发送的草稿'; input.focus(); input.setSelectionRange(2, 4);
    draw(make()); input = root.querySelector('textarea');
    assert.equal(input.value, '未发送的草稿'); assert.equal(document.activeElement, input); assert.equal(input.selectionStart, 2);
    const enter = options => input.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...options }));
    enter({ shiftKey: true }); enter({ isComposing: true }); assert.equal(actions.length, 0);
    enter({}); assert.equal(actions[0].payload.values.prompt, '未发送的草稿');
    draw(make('0', true)); input = root.querySelector('textarea'); enter({}); assert.equal(actions.length, 1);
    draw(make('1')); input = root.querySelector('textarea'); assert.equal(input.value, ''); assert.equal(document.activeElement, input);
    assert.ok(root.querySelector('strong')); assert.equal(root.querySelector('img,script,a,iframe'), null);
    assert.ok(root.textContent.includes('<script>'));
    assert.throws(() => validateTree({ type: 'message', role: 'admin' }));
    assert.throws(() => validateTree({ type: 'conversation', children: [{ type: 'composer' }] }));
  } finally { globalThis.document = prior; dom.window.close(); }
});

test('only enabled plugins with declared panels contribute activity bar buttons', async () => {
  const { JSDOM } = await import('jsdom'); const { createPluginPanel } = await import('./plugins/panel.js');
  const h = await harness();
  const commandOnly = manifest('example.commands');
  commandOnly.panels = [];
  delete commandOnly.commands[0].panel;
  await h.registry.install(await pkg(commandOnly)); h.registry.enable(commandOnly.id, true);
  const dom = new JSDOM('<button id="open-plugins"></button><div id="plugin-contributions"></div><div class="word-shell"><aside id="panel"></aside></div>');
  const prior = globalThis.document; globalThis.document = dom.window.document;
  let panel;
  try {
    panel = createPluginPanel({ target: dom.window, root: document.getElementById('panel'), host: h.host, registry: h.registry, connections: h.connections, catalog: new Map() });
    const rail = document.getElementById('plugin-contributions');
    assert.deepEqual([...rail.children].map(button => button.dataset.plugin), [h.id]);
    const card = document.querySelector(`.plugin-card[data-plugin="${commandOnly.id}"]`);
    card.querySelector('.plugin-package-title').click();
    const command = [...document.querySelectorAll(`.plugin-card[data-plugin="${commandOnly.id}"] button`)].find(button => button.textContent === '检查');
    assert.ok(command && !command.disabled, 'Command-only plugin remains usable from the manager');
    h.registry.enable(h.id, false); panel.draw();
    assert.equal(rail.children.length, 0);
    h.registry.enable(h.id, true); panel.draw();
    assert.deepEqual([...rail.children].map(button => button.dataset.plugin), [h.id]);
  } finally { panel?.dispose(); h.host.dispose(); globalThis.document = prior; dom.window.close(); }
});

test('switching plugin panels never reconciles a draft into another plugin with the same field ID', async () => {
  const { JSDOM } = await import('jsdom'); const { createPluginPanel } = await import('./plugins/panel.js');
  const code = `module.exports={async activate({api:sdk}){await sdk.ui.render('main',{type:'textarea',id:'shared',resetKey:'0',value:''});}};`;
  const h = await harness(await pkg(manifest(), code));
  const second = 'example.other'; await h.registry.install(await pkg(manifest(second), code)); h.registry.enable(second, true);
  const dom = new JSDOM('<button id="open-plugins"></button><div id="plugin-contributions"></div><div class="word-shell"><aside id="panel"></aside></div>');
  const prior = globalThis.document; globalThis.document = dom.window.document;
  let panel;
  try {
    panel = createPluginPanel({ target: dom.window, root: document.getElementById('panel'), host: h.host, registry: h.registry, connections: h.connections, catalog: new Map() });
    const open = id => document.querySelector(`#plugin-contributions [data-plugin="${id}"]`).click();
    open(h.id); await new Promise(resolve => setTimeout(resolve, 0)); panel.draw();
    document.querySelector('[data-field="shared"]').value = '第一插件的私有草稿';
    document.getElementById('open-plugins').click(); open(second);
    await h.host.state(second).starting; panel.draw();
    assert.equal(document.querySelector('[data-field="shared"]').value, '');
  } finally { panel?.dispose(); h.host.dispose(); globalThis.document = prior; dom.window.close(); }
});

test('connection settings commit atomically and reject invalid staged secrets without changing the current connection', async () => {
  const storage = memoryStorage(), requests = [];
  const broker = new ConnectionBroker({ storage, native: () => async request => { requests.push(request); return { data: [] }; } });
  const m = manifest();
  const call = () => broker.request(m, { connection: 'provider', path: '/models', method: 'GET', body: null, session: null });
  try {
    broker.setKey(m.id, 'provider', 'old-credential');
    const config = { settings: { model: 'next-model' }, bases: { provider: 'https://next.example/v1' } };
    await assert.rejects(broker.configure(m, config, { provider: 'invalid\nsecret' }), /密钥/);
    assert.equal(broker.getConfig(m).settings.model, 'mock-model');
    await call(); assert.equal(requests.at(-1).key, 'old-credential');
    await broker.configure(m, config, { provider: 'new-credential' });
    assert.equal(broker.getConfig(m).settings.model, 'next-model');
    assert.ok(broker.hasKey(m.id, 'provider')); await call();
    assert.equal(requests.at(-1).key, 'new-credential'); assert.equal(requests.at(-1).url, 'https://next.example/v1/models');
    assert.ok([...storage.data.values()].every(value => !value.includes('credential')));
    assert.throws(() => validateManifest({ ...m, panels: [{ id: 'main', title: 'x', icon: 'https://bad.example/icon.svg' }] }), /图标/);
  } finally { broker.dispose(); }
});

test('notice cards are passive; collapsed execution details keep the user choice across progress renders', async () => {
  const { JSDOM } = await import('jsdom'); const { renderTree } = await import('./plugins/ui.js');
  const dom = new JSDOM('<div id="root"></div>'); const prior = globalThis.document; globalThis.document = dom.window.document;
  try {
    const root = document.getElementById('root');
    const make = title => validateTree({ type: 'stack', children: [
      { type: 'details', id: 'execution-one', text: title, open: false, children: [{ type: 'activity', text: '读取文档', status: 'complete' }] },
      { type: 'notice', label: '请求未完成', text: '<img src="https://bad.example">', tone: 'error', children: [{ type: 'button', text: '重试', action: 'retry' }] },
    ] });
    const draw = tree => { const next = renderTree(tree, () => {}, root); root.replaceChildren(next); next.restoreFocus(); };
    draw(make('运行中')); assert.equal(root.querySelector('details').open, false);
    root.querySelector('details').open = true; draw(make('已完成')); assert.equal(root.querySelector('details').open, true);
    assert.equal(root.querySelectorAll('[role="alert"]').length, 1); assert.equal(root.querySelector('img'), null);
    assert.ok(root.textContent.includes('<img'));
  } finally { globalThis.document = prior; dom.window.close(); }
});

test('progress updates do not replace an active IME input and apply after composition ends', async () => {
  const { JSDOM } = await import('jsdom'); const { createPluginPanel } = await import('./plugins/panel.js');
  const code = `module.exports={async activate({api:sdk}){await sdk.ui.render('main',{type:'textarea',id:'draft',resetKey:'0',value:''});}};`;
  const h = await harness(await pkg(manifest(), code));
  const dom = new JSDOM('<div id="plugin-contributions"></div><div class="word-shell"><aside id="panel"></aside></div>');
  const prior = globalThis.document; globalThis.document = dom.window.document; let panel;
  try {
    panel = createPluginPanel({ target: dom.window, root: document.getElementById('panel'), host: h.host, registry: h.registry, connections: h.connections, catalog: new Map() });
    document.querySelector('#plugin-contributions button').click(); await new Promise(resolve => setTimeout(resolve, 0)); panel.draw();
    const input = document.querySelector('[data-field="draft"]'); input.value = '中文草稿'; input.focus();
    input.dispatchEvent(new dom.window.CompositionEvent('compositionstart', { bubbles: true }));
    await h.rpc('ui.render', { panel: 'main', tree: { type: 'stack', children: [{ type: 'text', text: '新的执行记录' }, { type: 'textarea', id: 'draft', resetKey: '0' }] } });
    panel.draw(); assert.equal(document.querySelector('[data-field="draft"]'), input);
    input.dispatchEvent(new dom.window.CompositionEvent('compositionend', { bubbles: true }));
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.ok(document.querySelector('.plugin-extension-content').textContent.includes('新的执行记录'));
    assert.equal(document.querySelector('[data-field="draft"]').value, '中文草稿');
  } finally { panel?.dispose(); h.host.dispose(); globalThis.document = prior; dom.window.close(); }
});

test('streaming SDK delivers incremental content and revocation aborts outstanding readers', async () => {
  const source = `module.exports={activate({api:sdk}){sdk.commands.registerCommand('inspect',async()=>{const session=await sdk.document.open();let text='';await sdk.network.stream('provider','/chat/completions',{stream:true},session.id,event=>{text+=event.choices?.[0]?.delta?.content||'';});return text;});}};`;
  const native = async () => ({}); let aborted = false, release;
  native.stream = async function* (request, signal) {
    yield new TextEncoder().encode('data: {"choices":[{"delta":{"content":"第一段"}}]}\n\n');
    await new Promise((resolve,reject)=>{release=resolve;signal.addEventListener('abort',()=>{aborted=true;reject(new Error('已停止请求'));},{once:true});});
    yield new TextEncoder().encode('data: [DONE]\n\n');
  };
  const h=await harness(await pkg(manifest(),source),{native});h.connections.setKey(h.id,'provider','test-secret');
  try {
    const running=h.host.command(h.id,'inspect');
    for(let i=0;i<50&&!release;i++)await new Promise(r=>setTimeout(r,2));assert.ok(release);
    h.registry.enable(h.id,false);await assert.rejects(running,/取消|撤销|未启用/);assert.equal(aborted,true);assert.equal(h.host.state(h.id).streams.size,0);
  }finally{h.host.dispose();}
});

test('native credential IPC and streamed byte chunks use bounded independent requests and cancellation', async () => {
  const code=await readFile(new URL('./plugins/native_transport.js',import.meta.url),'utf8'); const window={}, sent=[];let receive;
  const dioxus={send:m=>sent.push(m),recv:()=>new Promise(resolve=>{receive=resolve;})};
  const execute=new (Object.getPrototypeOf(async function(){}).constructor)('window','dioxus',code); const lifetime=execute(window,dioxus);
  try {
    const saved=window.InfinitePluginNative.credentials.set('example.test','provider','fake-secret');assert.equal(sent.at(-1).kind,'credential');receive({id:sent.at(-1).id,value:null});await saved;
    const loaded=window.InfinitePluginNative.credentials.get('example.test','provider');receive({id:sent.at(-1).id,value:'fake-secret'});assert.equal(await loaded,'fake-secret');
    const controller=new AbortController(), iterator=window.InfinitePluginNative.stream({url:'https://example.com/v1/chat/completions',key:'fake-secret',body:{stream:true}},controller.signal);
    const next=iterator.next();const id=sent.at(-1).id;assert.equal(sent.at(-1).stream,true);
    const bytes=new TextEncoder().encode('data: 中文\n\n');receive({id,chunk:Buffer.from(bytes).toString('base64')});assert.deepEqual((await next).value,bytes);
    const waiting=iterator.next();controller.abort();await assert.rejects(waiting,/停止/);assert.equal(sent.at(-1).kind,'cancel');
  } finally {window.InfinitePluginNative.dispose();receive({shutdown:true});await lifetime;}
});

test('inserting at a scope-relative cursor is exact, revalidated and cannot escape scope or split Unicode', async () => {
  assert.deepEqual(planEdits(base(), 'selection', [{ before: '', after: '插入', at: 1 }]), [{ from: 7, to: 7, before: '', insert: '插入' }]);
  assert.throws(() => planEdits(base(), 'selection', [{ before: '', after: 'x', at: 3 }]), /插入位置/);
  assert.throws(() => planEdits({ ...base(), markdown: '😀abc' }, 'document', [{ before: '', after: 'x', at: 1 }]), /Unicode/);
  const h = await harness();
  try {
    await h.host.configureAccess(h.id, { mode: 'edit', scope: 'selection' }); const session = await h.rpc('document.open');
    const proposal = await h.rpc('document.propose', { session: session.id, summary: '光标插入', edits: [{ before: '', after: '插入', at: 1 }] });
    h.host.approve(h.id, proposal.proposalId); assert.equal(h.document().markdown, '# 标题\n\n原插入文\n\n结尾');
  } finally { h.host.dispose(); }
});
test('image and inert HTML proposals wait for host-only single-use resource approval; dangerous protocols cannot be approved', async () => {
  const h = await harness();
  try {
    await h.host.configureAccess(h.id, { mode: 'edit', scope: 'document' }); let session = await h.rpc('document.open');
    const proposal = await h.rpc('document.propose', { session: session.id, summary: '插图', edits: [{ before: '原文', after: '![插图](https://images.example/a.png)' }] });
    assert.equal(h.host.state(h.id).proposals.get(proposal.proposalId).risks[0].value, 'https://images.example/a.png');
    assert.throws(() => h.host.approve(h.id, proposal.proposalId), /勾选/); assert.equal(h.applied.length, 0);
    await assert.rejects(h.rpc('document.propose', { session: session.id, summary: '伪造授权', edits: [{ before: '原文', after: '![x](https://images.example/a.png)' }], allowResources: true }), /未知/);
    h.host.approve(h.id, proposal.proposalId, { allowResources: true }); assert.equal(h.applied.length, 1);
    assert.equal(h.host.state(h.id).reviews.get(proposal.proposalId).status, 'applied');
    session = await h.rpc('document.open');
    const second = await h.rpc('document.propose', { session: session.id, summary: '另一张图', edits: [{ before: '结尾', after: '![x](https://images.example/b.png)' }] });
    assert.throws(() => h.host.approve(h.id, second.proposalId), /勾选/);
    for (const after of ['[x](java&#x73;cript:alert%281%29)', '![x](file:///private)', '<img src=x onerror=alert(1)>', '<script>alert(1)</script>', '![x](data:image/svg+xml,bad)']) await assert.rejects(h.rpc('document.propose', { session: session.id, summary: '危险内容', edits: [{ before: '结尾', after }] }));
    const html = await h.rpc('document.propose', { session: session.id, summary: '源码', edits: [{ before: '结尾', after: '<strong>HTML 源码</strong>' }] });
    assert.equal(h.host.state(h.id).proposals.get(html.proposalId).risks[0].kind, 'html');
    h.change(); assert.throws(() => h.host.approve(h.id, html.proposalId, { allowResources: true }));
  } finally { h.host.dispose(); }
});
test('stream renders retain the actual textarea, pressed buttons, open disclosures and host menus', async () => {
  const { JSDOM } = await import('jsdom'); const { renderTree } = await import('./plugins/ui.js');
  const dom = new JSDOM('<div id="root"></div>'), prior = globalThis.document; globalThis.document = dom.window.document;
  try {
    const root = document.getElementById('root'), actions = [];
    const tree = n => ({ type: 'conversation', children: [ { type: 'timeline', children: [{ type: 'details', id: 'run', text: '执行中', open: false, children: [{ type: 'text', text: `读取 ${n}` }] }, { type: 'message', id: 'live', role: 'assistant', text: `流式输出 ${n}` }] }, { type: 'composer', children: [{ type: 'textarea', id: 'prompt', resetKey: '0' }, { type: 'row', children: [{ type: 'button', action: 'send', text: '加入队列', shortcut: 'enter' }] }] } ] });
    const draw = n => { const next = renderTree(validateTree(tree(n)), (action, payload) => actions.push({ action, payload }), root); if (root.firstChild !== next) root.replaceChildren(next); next.restoreFocus(); };
    draw(0); const input = root.querySelector('textarea'), send = root.querySelector('button'), details = root.querySelector('details');
    const review = document.createElement('section'); review.className = 'plugin-preview'; root.querySelector('.plugin-node-timeline').append(review);
    const hostMenu = document.createElement('details'); hostMenu.open = true; hostMenu.textContent = 'Agent'; root.querySelector('.plugin-node-row').prepend(hostMenu);
    input.value = '继续修改'; input.focus(); input.setSelectionRange(1, 3); details.open = true;
    send.dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true }));
    for (let i = 1; i <= 40; i++) draw(i);
    send.dispatchEvent(new dom.window.MouseEvent('mouseup', { bubbles: true })); send.click();
    assert.equal(root.querySelector('textarea'), input); assert.equal(root.querySelector('button'), send); assert.equal(root.querySelector('details'), details);
    assert.equal(details.open, true); assert.equal(hostMenu.open, true); assert.equal(document.activeElement, input); assert.equal(input.selectionStart, 1);
    assert.equal(actions[0].payload.values.prompt, '继续修改'); assert.ok(root.textContent.includes('流式输出 40'));
    const expanded = tree(41); expanded.children[0].children.push({ type: 'text', text: '新增工具步骤' });
    const same = renderTree(validateTree(expanded), () => {}, root); same.restoreFocus();
    assert.equal(root.querySelector('.plugin-node-timeline').lastElementChild, review);
  } finally { globalThis.document = prior; dom.window.close(); }
});
test('file review switches red/green views without fetching resources and preserves its tab and grant during progress', async () => {
  const { JSDOM } = await import('jsdom'); const { createReviewRenderer, diffLines } = await import('./plugins/review.js');
  assert.deepEqual(diffLines('alpha\nsame\nbeta', 'ALPHA\nsame\nBETA').map(line => line.type), ['remove', 'add', 'context', 'remove', 'add']);
  const dom = new JSDOM('<div id="review"></div>'), prior = globalThis.document; globalThis.document = dom.window.document;
  try {
    const root = document.getElementById('review'), approvals = [], host = { approve: (...args) => approvals.push(args), discard: () => {} };
    const proposal = { document: '草稿.ipkg', summary: '加插图', edits: [{ before: '旧文\n保留', insert: '![图](https://example.com/a)\n保留', line: 8 }], risks: [{ kind: 'image', value: 'https://example.com/a', label: '插入图片' }] };
    const state = { proposals: new Map([['p1', proposal]]), reviews: new Map() }, draw = createReviewRenderer(root, host, action => action()); draw('test.plugin', state);
    assert.equal(root.querySelector('img,iframe,script'), null); assert.ok(root.querySelector('.ie-diff-remove')); assert.ok(root.querySelector('.ie-diff-add'));
    const tab = root.querySelector('[data-view="after"]'); tab.click(); const checkbox = root.querySelector('input'); checkbox.checked = true; checkbox.dispatchEvent(new dom.window.Event('change'));
    for (let i = 0; i < 20; i++) draw('test.plugin', state);
    assert.equal(root.querySelector('[data-view="after"]'), tab); assert.equal(tab.getAttribute('aria-selected'), 'true'); assert.equal(root.querySelector('input'), checkbox);
    [...root.querySelectorAll('button')].find(button => button.textContent === '确认应用全部修改').click(); assert.equal(approvals[0][2].allowResources, true);
    state.proposals.clear(); state.reviews.set('p1', { ...proposal, status: 'applied' }); draw('test.plugin', state);
    assert.equal(root.querySelector('[data-view="after"]'), tab); assert.equal(tab.getAttribute('aria-selected'), 'true'); assert.ok(root.textContent.includes('已应用')); assert.equal(root.querySelector('input'), null);
  } finally { globalThis.document = prior; dom.window.close(); }
});
test('the isolated AI plugin queues follow-ups while streaming, preserves reasoning disclosure, and sends them after completion', async () => {
  const packageValue = JSON.parse(await readFile(new URL('../assets/plugins/infinite.ai.infplugin.json', import.meta.url), 'utf8'));
  let release, calls = 0;
  const native = async (request, signal) => {
    calls++;
    if (calls === 1) return new Promise((resolve, reject) => { release = () => resolve({ choices: [{ message: { content: '第一条回复', reasoning_summary: '正在检查结构。' } }] }); signal.addEventListener('abort', () => reject(new Error('已取消'))); });
    return { choices: [{ message: { content: '已经处理后续消息' } }] };
  };
  const h = await harness(packageValue, { native });
  try {
    h.connections.setKey(h.id, 'provider', 'queue-fixture');
    const running = h.host.invoke(h.id, 'action', 'send', { values: { prompt: '第一条请求' } });
    for (let i = 0; i < 100 && !release; i++) await new Promise(resolve => setTimeout(resolve, 5));
    assert.ok(release); await h.host.invoke(h.id, 'action', 'send', { values: { prompt: '后续请求' } });
    let tree = h.host.state(h.id).trees.get('assistant');
    assert.ok(JSON.stringify(tree).includes('待发送 · 1'));
    assert.equal(tree.children[0].children.find(item => item.id?.startsWith('execution-')).open, false);
    release(); await running;
    tree = h.host.state(h.id).trees.get('assistant');
    assert.equal(calls, 2); assert.ok(JSON.stringify(tree).includes('已经处理后续消息')); assert.ok(!JSON.stringify(tree).includes('待发送 · 1'));
    const messages = h.host.state(h.id).viewState.conversation; assert.equal(messages.filter(item => item.content === '后续请求').length, 1);
    assert.equal(h.host.state(h.id).status, 'active'); assert.equal(h.host.state(h.id).pending, 0);
  } finally { h.host.dispose(); }
});

test('saved Agent conversations resume independently after switching and restarting the host', async () => {
  const ai = JSON.parse(await readFile(new URL('../assets/plugins/infinite.ai.infplugin.json', import.meta.url)));
  const requests = [];
  const native = async request => {
    requests.push(request.body.messages.slice(1));
    return { choices: [{ message: { content: '回复 ' + requests.length } }] };
  };
  let h = await harness(ai, { native });
  const state = () => h.host.state(h.id);
  const send = (prompt, context) => h.host.invoke(h.id, 'action', 'send', { values: { prompt }, context });
  try {
    h.connections.setKey(h.id, 'provider', 'test-key');
    const first = state().viewState.conversationId;
    h.host.stageAttachment(h.id, { name: '笔记', kind: 'text', text: '附件内容' });
    const attachment = h.host.captureAttachments(h.id);
    await send('第一段对话', attachment);
    await h.host.switchConversation(h.id, null, '第一段草稿');
    const second = state().viewState.conversationId;
    assert.notEqual(first, second);
    assert.throws(() => state().attachments.read(attachment.token));
    await send('第二段对话');
    assert.deepEqual(requests.at(-1), [{ role: 'user', content: '第二段对话' }]);
    assert.equal(await h.host.switchConversation(h.id, first, '第二段草稿'), '第一段草稿');
    assert.equal(state().attachments.read(attachment.token)[0].text, '附件内容');
    await send('继续第一段');
    assert.deepEqual(requests.at(-1).slice(0, 2).map(m => m.content), ['第一段对话', '回复 1']);
    const storage = h.storage;
    h.host.dispose();
    h = await harness(ai, { native, storage });
    h.connections.setKey(h.id, 'provider', 'test-key');
    assert.equal(state().viewState.conversationId, first);
    assert.equal(state().viewState.conversation.at(-1).content, '回复 3');
    await send('重新打开后继续');
    assert.deepEqual(requests.at(-1).map(m => m.content), ['第一段对话', '回复 1', '继续第一段', '回复 3', '重新打开后继续']);
    await h.host.switchConversation(h.id, second);
    await send('继续第二段');
    assert.deepEqual(requests.at(-1).map(m => m.content), ['第二段对话', '回复 2', '继续第二段']);
  } finally { h.host.dispose(); }
});

test('legacy panel messages become a saved conversation and older turns stay readable beyond the render window', async () => {
  const ai = JSON.parse(await readFile(new URL('../assets/plugins/infinite.ai.infplugin.json', import.meta.url)));
  const h = await harness(ai, { native: async () => ({ choices: [{ message: { content: '新回复' } }] }) });
  try {
    const state = h.host.state(h.id);
    h.host.deactivate(h.id);
    state.viewState = { conversation: Array.from({ length: 16 }, (_, index) => ({
      role: index % 2 ? 'assistant' : 'user', content: '旧消息 ' + index,
    })) };
    await h.host.activate(h.id);
    const first = state.viewState.conversationId;
    h.connections.setKey(h.id, 'provider', 'test-key');
    await h.host.invoke(h.id, 'action', 'send', { values: { prompt: '继续旧对话' } });
    await h.host.switchConversation(h.id, null);
    await h.host.switchConversation(h.id, first);
    await h.host.invoke(h.id, 'action', 'older');
    const timeline = () => state.trees.get('assistant').children[0].children;
    assert.deepEqual(timeline().filter(item => item.type === 'message').map(item => item.text), ['旧消息 0', '旧消息 1']);
    await h.host.invoke(h.id, 'action', 'latest');
    assert.equal(timeline().filter(item => item.type === 'message').at(-1).text, '新回复');
  } finally { h.host.dispose(); }
});

test('switching away from an in-flight turn keeps its queue and late answer out of the next conversation', async () => {
  const ai = JSON.parse(await readFile(new URL('../assets/plugins/infinite.ai.infplugin.json', import.meta.url)));
  let release, started;
  const waiting = new Promise(resolve => { started = resolve; });
  const native = () => new Promise(resolve => {
    release = () => resolve({ choices: [{ message: { content: '迟到的回复' } }] });
    started();
  });
  const h = await harness(ai, { native });
  const state = () => h.host.state(h.id).viewState;
  const send = prompt => h.host.invoke(h.id, 'action', 'send', { values: { prompt } });
  try {
    h.connections.setKey(h.id, 'provider', 'test-key');
    const first = state().conversationId;
    const stopped = assert.rejects(send('尚未完成'));
    await waiting;
    await send('排队的请求');
    await h.host.switchConversation(h.id, null);
    release();
    await stopped;
    assert.deepEqual(state().conversation, []);
    assert.deepEqual(state().queue, []);
    await h.host.switchConversation(h.id, first);
    assert.deepEqual(state().conversation.map(item => item.content), ['尚未完成', '任务已停止。']);
    assert.deepEqual(state().queue.map(item => item.value), ['排队的请求']);
  } finally { h.host.dispose(); }
});

test('automatic approval is host-owned, persists, renews the owner session and still requires separate resource consent', async () => {
  const h = await harness();
  try {
    h.host.setApproval(h.id, 'auto'); assert.equal(h.host.savedApproval(h.id), 'auto');
    const readSession = await h.rpc('document.open');
    await assert.rejects(h.rpc('document.propose', { session: readSession.id, summary: '越权', edits: [{ before: '原文', after: '修改' }] }), /只读/);
    await assert.rejects(h.rpc('approval.set', { approval: 'auto' }), /未知/);
    await h.host.configureAccess(h.id, { mode: 'edit', scope: 'selection' });
    const session = await h.rpc('document.open');
    const first = await h.rpc('document.propose', { session: session.id, summary: '自动改文', edits: [{ before: '原文', after: '自动修改' }] });
    assert.equal(first.applied, true); assert.equal(first.awaiting_user_review, false); assert.equal(first.length, 4); assert.equal(h.applied.length, 1);
    assert.equal((await h.rpc('document.read', { session: session.id, offset: 0, length: 100 })).markdown, '自动修改');
    const second = await h.rpc('document.propose', { session: session.id, summary: '继续修改', edits: [{ before: '自动修改', after: '后续正文' }] }); assert.equal(second.applied, true); assert.equal(h.applied.length, 2);
    const image = await h.rpc('document.propose', { session: session.id, summary: '外部资源', edits: [{ before: '后续正文', after: '![x](https://images.example/x.png)' }] });
    assert.equal(image.applied, false); assert.equal(h.applied.length, 2); assert.throws(() => h.host.approve(h.id, image.proposalId), /勾选/);
    h.registry.grant(h.id, 'document.propose', false); assert.equal(h.host.savedApproval(h.id), 'manual'); assert.equal(h.host.state(h.id).approval, 'manual');
  } finally { h.host.dispose(); }
});
test('staged attachments are unreadable until sent, scoped to their plugin, memory only and cleared on revocation', async () => {
  const h = await harness();
  try {
    const staged = h.host.stageAttachment(h.id, { name: '参考.md', kind: 'text', text: '只随发送公开的参考正文' });
    await assert.rejects(h.rpc('attachments.read', { context: staged.id }), /失效/);
    await assert.rejects(h.rpc('attachments.stage', { kind: 'text', text: 'forged' }), /未知/);
    const context = h.host.captureAttachments(h.id); assert.equal(h.host.state(h.id).attachments.pending.length, 0);
    assert.equal((await h.rpc('attachments.read', { context: context.token }))[0].text, '只随发送公开的参考正文');
    const other = 'example.other'; await h.registry.install(await pkg(manifest(other))); h.registry.enable(other, true); await h.host.openPanel(other, 'main');
    await assert.rejects(h.host.rpc(other, h.host.state(other).generation, 'attachments.read', { context: context.token }), /失效/);
    h.host.deactivate(h.id); await h.host.activate(h.id); assert.equal((await h.rpc('attachments.read', { context: context.token }))[0].name, '参考.md');
    assert.ok([...h.storage.data.values()].every(value => !value.includes('只随发送公开的参考正文')));
    assert.throws(() => h.host.stageAttachment(h.id, { name: 'remote.png', kind: 'image', url: 'https://bad.example/x' }), /图片/);
    h.registry.grant(h.id, 'document.read', false); await h.host.activate(h.id); await assert.rejects(h.rpc('attachments.read', { context: context.token }), /未授权/);
    assert.equal(h.host.state(h.id).attachments.turns.size, 0);
  } finally { h.host.dispose(); }
});
test('isolated AI uses attached text/images on the submitted turn, accepts image-only sends and preserves them for retries/follow-ups', async () => {
  const packageValue = JSON.parse(await readFile(new URL('../assets/plugins/infinite.ai.infplugin.json', import.meta.url), 'utf8'));
  const requests = [], native = async request => { requests.push(structuredClone(request.body)); return { choices: [{ message: { content: '已读取附件' } }] }; };
  const h = await harness(packageValue, { native });
  try {
    h.connections.setKey(h.id, 'provider', 'attachment-fixture');
    h.host.stageAttachment(h.id, { name: 'notes.md', kind: 'text', text: '# 参考\n附件专属内容' });
    h.host.stageAttachment(h.id, { name: 'drawing.png', kind: 'image', url: 'data:image/png;base64,iVBORw0KGgo=' });
    assert.equal(requests.length, 0); const context = h.host.captureAttachments(h.id);
    await h.host.invoke(h.id, 'action', 'send', { values: { prompt: '' }, context });
    const content = requests[0].messages.at(-1).content; assert.ok(content.some(part => part.text?.includes('附件专属内容'))); assert.ok(content.some(part => part.type === 'image_url' && part.image_url.url.startsWith('data:image/png')));
    assert.equal(h.host.state(h.id).trees.get('assistant').children[0].children.find(item => item.role === 'user').attachmentContext, context.token);
    await h.host.invoke(h.id, 'action', 'send', { values: { prompt: '继续解释附件' } });
    assert.ok(requests[1].messages.at(-1).content.some(part => part.text?.includes('附件专属内容')));
    assert.ok([...h.storage.data.values()].every(value => !value.includes('附件专属内容')));
  } finally { h.host.dispose(); }
});
test('editor-owned change API is read-only, scoped to plugin generation and cannot reveal another plugin record', async () => {
  const h = await harness();
  try {
    await h.host.configureAccess(h.id, { mode: 'edit', scope: 'document' }); const session = await h.rpc('document.open');
    const receipt = await h.rpc('document.propose', { session: session.id, summary: '修改', edits: [{ before: '原文', after: '新文' }] });
    const item = await h.rpc('changes.get', { id: receipt.proposalId }); assert.equal(item.edits[0].before, '原文'); assert.equal(item.beforeSource, undefined);
    assert.equal((await h.rpc('changes.list')).length, 1); await h.rpc('changes.show', { id: item.id, hunk: 0 }); assert.equal(h.host.changes.open, true);
    await assert.rejects(h.rpc('changes.revert', { id: item.id }), /未知/); await assert.rejects(h.rpc('changes.approve', { id: item.id }), /未知/);
    const other = 'example.other'; await h.registry.install(await pkg(manifest(other))); h.registry.enable(other, true); await h.host.openPanel(other, 'main');
    await assert.rejects(h.host.rpc(other, h.host.state(other).generation, 'changes.get', { id: item.id }), /不属于/);
    await assert.rejects(h.host.rpc(other, h.host.state(other).generation, 'changes.hide', {}), /不属于/);
    await h.host.configureAccess(h.id, { mode: 'read', scope: 'selection' }); await assert.rejects(h.rpc('changes.get', { id: item.id }), /不属于/);
    assert.ok(h.host.changes.get(item.id)); // Editor retains the record, independently of the plugin capability.
  } finally { h.host.dispose(); }
});
test('isolated AI keeps each change reference after its own answer when later turns are rendered', async () => {
  const packageValue = JSON.parse(await readFile(new URL('../assets/plugins/infinite.ai.infplugin.json', import.meta.url), 'utf8'));
  let calls = 0;
  const h = await harness(packageValue, { native: async () => {
    calls++; const n = Math.ceil(calls / 2);
    return calls % 2 ? { choices: [{ message: { tool_calls: [{ id: 'write', type: 'function', function: { name: 'propose_edits', arguments: JSON.stringify({ summary: `第${n}轮`, edits: [{ before: '原文', after: `新文${n}` }] }) } }] } }] } : { choices: [{ message: { content: `第${n}轮回复` } }] };
  } });
  try {
    h.connections.setKey(h.id, 'provider', 'turn-fixture'); await h.host.configureAccess(h.id, { mode: 'agent', scope: 'document' });
    await h.host.invoke(h.id, 'action', 'send', { values: { prompt: '第一轮' } }); await h.host.invoke(h.id, 'action', 'send', { values: { prompt: '第二轮' } });
    const timeline = h.host.state(h.id).trees.get('assistant').children[0].children, refs = timeline.filter(item => item.type === 'changes'); assert.equal(refs.length, 2); assert.notEqual(refs[0].value, refs[1].value);
    for (const ref of refs) { const index = timeline.indexOf(ref); assert.equal(timeline[index - 1].role, 'assistant'); }
    assert.ok(timeline.indexOf(refs[0]) < timeline.findIndex(item => item.text === '第二轮'));
    assert.ok(h.host.state(h.id).viewState.conversation.filter(item => item.role === 'assistant').every(item => item.changes.length === 1));
  } finally { h.host.dispose(); }
});

test('send captures the selected text before queued input changes the selection', async () => {
  const h = await harness();
  try {
    const context = h.host.captureSendContext(h.id);
    h.document().selection = { anchor: 0, head: 0 };
    const files = await h.rpc('attachments.read', { context: context.token });
    assert.equal(files.length, 1); assert.equal(files[0].text, '原文');
  } finally { h.host.dispose(); }
});
test('file RPC enforces grants, read-only mode, host approval and workspace identity', async () => {
  const m = manifest(); m.permissions.push('files.read', 'files.write');
  const calls = [];
  const h = await harness(await pkg(m), { files: async args => {
    calls.push(args); return args.action === 'status' ? { available: true, root: 'work', workspace: 'host-token' } : { applied: true };
  } });
  try {
    await h.rpc('files.status');
    await assert.rejects(h.rpc('files.write', { path: 'a.md', content: 'new', expected: null }), /只读/);
    await h.host.configureAccess(h.id, { mode: 'edit', scope: 'document' });
    await assert.rejects(h.rpc('files.write', { path: 'a.md', content: 'new', expected: null }), /状态/);
    await h.rpc('files.status');
    await h.rpc('files.write', { path: 'a.md', content: 'new', expected: null });
    assert.equal(calls.at(-1).approval, 'manual'); assert.equal(calls.at(-1).workspace, 'host-token');
    await assert.rejects(h.rpc('files.write', { path: 'a.md', content: 'new', expected: null, approval: 'auto' }), /未知字段/);
    h.registry.grant(h.id, 'files.write', false); await h.host.activate(h.id);
    await assert.rejects(h.rpc('files.write', { path: 'a.md', content: 'new', expected: null }), /未授权/);
  } finally { h.host.dispose(); }
});

test('package-only non-AI plugins use the public SDK without document modification permission', async () => {
  const m = manifest('example.workspace'); m.permissions = ['package.read', 'package.write']; m.connections = [];
  m.commands = [{ id: 'workspace', title: 'Workspace', panel: 'main', permissions: [] }];
  const code = `module.exports = { activate({api:sdk}) { sdk.commands.registerCommand('workspace', async () => {
    await sdk.package.status(); await sdk.package.write('notes/a.txt', 'hello', null);
    const file = await sdk.package.read('notes/a.txt');
    const layout = await sdk.package.read('layout.toml');
    await sdk.package.applyTheme('layout.toml', { version: 1, id: 'sample', name: 'Sample', style: {} }, layout.version);
    await sdk.package.delete('notes/a.txt', file.version); return file.content;
  }); } };`;
  const calls = [];
  const h = await harness(await pkg(m, code), { packageFiles: async args => {
    calls.push(args); if (args.action === 'status') return { available: true, id: 'current' };
    if (args.action === 'read') return { content: 'hello', version: 'a'.repeat(64) };
    return { applied: true, saved: false };
  } });
  try {
    await assert.rejects(h.rpc('package.write', { path: 'notes/a.txt', content: 'x', expected: null, encoding: 'utf8' }), /Agent/);
    await h.host.configureAccess(h.id, { mode: 'edit', scope: 'document' }); h.host.setApproval(h.id, 'auto');
    assert.equal(await h.host.command(h.id, 'workspace'), 'hello');
    assert.deepEqual(calls.map(item => item.action), ['status', 'write', 'read', 'read', 'write', 'delete']);
    assert.equal(calls[4].encoding, 'theme-json');
    assert.equal(calls[4].expected, 'a'.repeat(64));
    assert.equal(JSON.parse(calls[4].content).id, 'sample');
    assert.ok(calls.slice(1).every(item => item.package === 'current' && item.approval === 'auto'));
    await assert.rejects(h.rpc('package.write', { path: 'x', content: '', expected: null, encoding: 'utf8', approval: 'auto' }), /未知字段/);
    await h.host.configureAccess(h.id, { mode: 'edit', scope: 'selection' });
    await assert.rejects(h.rpc('package.delete', { path: 'x', expected: 'a'.repeat(64) }), /范围/);
    await assert.rejects(h.rpc('package.read', { path: 'document.md', encoding: 'utf8', offset: 0, length: 16000 }), /仅选区/);
  } finally { h.host.dispose(); }
});
test('external file auto approval is separate, persisted, and cannot be supplied by a plugin', async () => {
  const m = manifest(); m.permissions.push('files.read', 'files.write'); const calls = [];
  const h = await harness(await pkg(m), { files: async args => { calls.push(args); return args.action === 'status' ? { available: true, workspace: 'root' } : { entries: [] }; } });
  try {
    await h.rpc('files.status'); h.host.setApproval(h.id, 'auto');
    await h.rpc('files.list', { path: '' }); assert.equal(calls.at(-1).approval, 'manual');
    h.host.setExternalAuto(h.id, true); await h.rpc('files.read', { path: 'a.txt', offset: 0, length: 100 }); assert.equal(calls.at(-1).approval, 'auto');
    assert.equal(JSON.parse(h.storage.getItem(`infinite-editor.plugin-preferences.${h.id}`)).externalAuto, true);
    h.host.setExternalAuto(h.id, false); await h.rpc('files.list', { path: '' }); assert.equal(calls.at(-1).approval, 'manual');
    await assert.rejects(h.rpc('files.list', { path: '', approval: 'auto' }), /未知字段/);
  } finally { h.host.dispose(); }
});

test('Agent document reads and proposals stay inside a backward mouse selection', async () => {
  const h = await harness();
  try {
    await h.host.configureAccess(h.id, { mode: 'edit', scope: 'document' });
    h.document().selection = { anchor: 8, head: 6 };
    const session = await h.rpc('document.open', { preferSelection: true });
    assert.equal(session.scope, 'selection');
    assert.deepEqual(session.selection, { anchor: 2, head: 0 });
    const read = await h.rpc('document.read', { session: session.id, offset: 0, length: 16000 });
    assert.equal(read.markdown, '原文');
    await assert.rejects(h.rpc('document.propose', { session: session.id, summary: '错误范围', edits: [{ before: '结尾', after: '改写' }] }), /原文不存在/);
    h.document().selection = { anchor: 6, head: 6 };
    assert.equal((await h.rpc('document.open', { preferSelection: true })).scope, 'document');
  } finally { h.host.dispose(); }
});

test('switching chats preserves the visible partial response and a stale panel cannot erase it', async () => {
  const ai = JSON.parse(await readFile(new URL('../assets/plugins/infinite.ai.infplugin.json', import.meta.url)));
  const native = async () => {};
  native.stream = async function* (_, signal) {
    yield { choices: [{ delta: { content: '已生成的部分' } }] };
    await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
  };
  const h = await harness(ai, { native });
  try {
    h.connections.setKey(h.id, 'provider', 'test-key');
    const state = h.host.state(h.id);
    const first = state.viewState.conversationId;
    const stopped = assert.rejects(h.host.invoke(h.id, 'action', 'send', { values: { prompt: '继续写' } }));
    for (let i = 0; i < 100 && !JSON.stringify(state.trees.get('assistant')).includes('已生成的部分'); i++) await new Promise(resolve => setTimeout(resolve, 10));
    await h.host.switchConversation(h.id, null);
    await stopped;
    const archive = JSON.parse(h.storage.getItem('infinite-editor.extension-global.' + h.id)).conversations;
    assert.equal(archive.threads[first].messages.at(-1).content, '已生成的部分');
    assert.deepEqual(state.viewState.conversation, []);
    await h.host.switchConversation(h.id, first);
    assert.deepEqual(state.viewState.conversation.map(m => m.content), ['继续写', '已生成的部分', '任务已停止。']);
    h.host.deactivate(h.id);
    state.viewState.conversation = state.viewState.conversation.slice(0, 1);
    await h.host.activate(h.id);
    assert.equal(state.viewState.conversation[1].content, '已生成的部分');
  } finally { h.host.dispose(); }
});

test('Claude Agent backend keeps provider credentials host-side and checks document session and permissions', async () => {
  const sent = [];
  const native = {
    spawnClaude(config, onMessage, onExit) {
      assert.equal(config.base, 'https://example.com/v1'); assert.equal(config.key, 'private-provider-key');
      return {
        ready: Promise.resolve(),
        postMessage(message) {
          sent.push(message);
          if (message.kind === 'start') onMessage({ kind: 'tool', id: '1', name: 'get_outline', args: {} });
          else if (message.kind === 'result') onMessage({ kind: 'done', content: '完成' });
          else if (message.kind === 'cancel') onExit(new Error('stopped'));
        },
        dispose() { onExit(new Error('stopped')); },
      };
    },
  };
  const m = manifest('infinite.ai'); m.settings[0].default = 'claude-sonnet-4-6';
  const h = await harness(await pkg(m), { native, target: { InfinitePluginNative: native } });
  try {
    h.connections.setKey(h.id, 'provider', 'private-provider-key');
    const api = h.runtimes[0].binding.api;
    const session = await api.document.open();
    const body = { model: 'claude-sonnet-4-6', messages: [{ role: 'user', content: '测试' }], tools: [] };
    const result = await api.network.claude('provider', body, session.id, async call => {
      assert.deepEqual(call, { id: '1', name: 'get_outline', args: {} });
      return api.document.outline(session.id);
    }, async () => {});
    assert.equal(result, '完成');
    assert.ok(sent.some(m => m.kind === 'result'));
    assert.ok(!JSON.stringify(sent).includes('private-provider-key'));
    await assert.rejects(api.network.claude('provider', { ...body, tools: [{}] }, null, async () => {}, async () => {}), /无文档会话/);
    await assert.rejects(api.network.claude('search', body, session.id, async () => {}, async () => {}), /无权/);
    await assert.rejects(api.network.claude('provider', { ...body, model: 'different' }, session.id, async () => {}, async () => {}), /Claude 模型/);
    h.change();
    await assert.rejects(api.network.claude('provider', body, session.id, async () => {}, async () => {}), /会话已失效/);
  } finally { h.host.dispose(); }
});

test('Agent edits, regenerates and deletes stable message turns without resurrecting old context', async () => {
  const ai = JSON.parse(await readFile(new URL('../assets/plugins/infinite.ai.infplugin.json', import.meta.url)));
  const requests = [];
  const h = await harness(ai, { native: async request => {
    requests.push(structuredClone(request.body));
    return { choices: [{ finish_reason: 'stop', message: { content: '回答 ' + requests.length } }] };
  } });
  try {
    h.connections.setKey(h.id, 'provider', 'test-key');
    const state = h.host.state(h.id);
    const send = prompt => h.host.invoke(h.id, 'action', 'send', { values: { prompt } });
    const invoke = (action, target, values = {}) => h.host.invoke(h.id, 'action', action, { target, values });
    const messages = () => state.viewState.conversation;
    await send('最初的请求'); await send('后续请求');
    const first = messages()[0].id, latest = messages().at(-1).id;
    await invoke('regenerate-message', latest);
    assert.deepEqual(messages().map(item => item.content), ['最初的请求', '回答 1', '后续请求', '回答 3']);
    assert.equal(messages().filter(item => item.role === 'user').length, 2);
    await invoke('edit-message', first);
    const tree = JSON.stringify(state.trees.get('assistant'));
    assert.match(tree, /编辑消息/);
    await invoke('save-edit', first, { 'edit-message': '改过的请求' });
    assert.deepEqual(messages().map(item => item.content), ['改过的请求', '回答 4']);
    assert.ok(!JSON.stringify(requests.at(-1).messages).includes('后续请求'));
    assert.equal(messages()[0].id, first);
    const reply = messages().at(-1).id;
    await invoke('delete-message', reply);
    await invoke('confirm-turn', reply);
    assert.deepEqual(messages().map(item => item.content), ['改过的请求']);
    await invoke('regenerate-message', first);
    assert.deepEqual(messages().map(item => item.content), ['改过的请求', '回答 5']);
    await invoke('delete-message', first);
    await invoke('confirm-turn', first);
    assert.deepEqual(messages(), []);
    // A stale panel cache must never revive a turn removed from durable history.
    const stale = { ...state.viewState, archiveRevision: state.viewState.archiveRevision - 1, conversation: [{ id: first, role: 'user', content: '改过的请求' }] };
    h.host.deactivate(h.id); state.viewState = stale;
    await h.host.activate(h.id);
    assert.deepEqual(messages(), []);
  } finally { h.host.dispose(); }
});

test('Agent branches a historical message and manages thread title, pin, archive, search and permanent deletion', async () => {
  const ai = JSON.parse(await readFile(new URL('../assets/plugins/infinite.ai.infplugin.json', import.meta.url)));
  const h = await harness(ai, { native: async () => ({ choices: [{ finish_reason: 'stop', message: { content: '答复' } }] }) });
  try {
    h.connections.setKey(h.id, 'provider', 'test-key');
    const state = h.host.state(h.id);
    const send = prompt => h.host.invoke(h.id, 'action', 'send', { values: { prompt } });
    await send('科研背景'); await send('后续独立内容');
    const original = state.viewState.conversationId;
    const response = await h.host.invoke(h.id, 'action', 'fork-message', { target: state.viewState.conversation[1].id, values: {} });
    const branch = response.switchConversation;
    assert.notEqual(branch, original);
    await h.host.switchConversation(h.id, branch, '源会话的草稿');
    assert.deepEqual(state.viewState.conversation.map(item => item.content), ['科研背景', '答复']);
    await h.host.manageConversation(h.id, 'rename', branch, '独立论文章节');
    await h.host.manageConversation(h.id, 'pin', branch);
    let history = h.host.conversationHistory(h.id);
    assert.equal(history.options[0].title, '独立论文章节');
    assert.equal(history.options[0].pinned, true);
    assert.equal(history.search('后续独立内容').length, 1);
    await h.host.manageConversation(h.id, 'archive', branch);
    assert.equal(state.viewState.conversationId, original);
    history = h.host.conversationHistory(h.id);
    assert.equal(history.search('独立论文章节').length, 0);
    assert.equal(history.search('独立论文章节', true)[0].archived, true);
    await h.host.manageConversation(h.id, 'archive', branch);
    await h.host.manageConversation(h.id, 'delete', branch);
    assert.ok(!h.host.conversationHistory(h.id).options.some(option => option.id === branch));
    assert.equal(state.viewState.conversation.length, 4);
    await h.host.manageConversation(h.id, 'delete', original);
    assert.notEqual(state.viewState.conversationId, original);
    assert.deepEqual(state.viewState.conversation, []);
    assert.ok(!h.host.conversationHistory(h.id).options.some(option => option.id === original));
  } finally { h.host.dispose(); }
});

test('Plan mode supplies read-only model tools and configurable reasoning effort', async () => {
  const ai = JSON.parse(await readFile(new URL('../assets/plugins/infinite.ai.infplugin.json', import.meta.url)));
  const requests = [];
  const h = await harness(ai, { native: async request => { requests.push(request.body); return { choices: [{ finish_reason: 'stop', message: { content: '计划' } }] }; } });
  try {
    h.connections.setKey(h.id, 'provider', 'test-key');
    const config = h.connections.getConfig(ai.manifest); config.settings['reasoning-effort'] = 'high';
    h.connections.saveConfig(ai.manifest, config);
    await h.host.configureAccess(h.id, { mode: 'plan', scope: 'document' });
    await h.host.invoke(h.id, 'action', 'send', { values: { prompt: '规划修改' } });
    const request = requests.at(-1);
    assert.equal(request.reasoning_effort, 'high');
    assert.match(request.messages[0].content, /只读规划/);
    assert.ok(!request.tools.some(tool => ['propose_edits', 'write_file', 'delete_package_file', 'apply_paper_theme'].includes(tool.function.name)));
    assert.equal(h.applied.length, 0);
  } finally { h.host.dispose(); }
});

test('queued Agent requests can be edited, reordered, removed and sent by interrupting the active run', async () => {
  const ai = JSON.parse(await readFile(new URL('../assets/plugins/infinite.ai.infplugin.json', import.meta.url)));
  let started = false, cancelled = false;
  const requests = [];
  const native = async (request, signal) => {
    requests.push(request.body);
    if (requests.length === 1) return new Promise((resolve, reject) => {
      started = true;
      signal.addEventListener('abort', () => { cancelled = true; reject(new Error('已停止请求')); }, { once: true });
    });
    return { choices: [{ finish_reason: 'stop', message: { content: '完成新请求' } }] };
  };
  const h = await harness(ai, { native });
  try {
    h.connections.setKey(h.id, 'provider', 'test-key');
    const state = h.host.state(h.id);
    const send = prompt => h.host.invoke(h.id, 'action', 'send', { values: { prompt } });
    const invoke = (action, target, values = {}) => h.host.invoke(h.id, 'action', action, { target, values });
    const current = send('原任务');
    for (let i = 0; i < 100 && !started; i++) await new Promise(resolve => setTimeout(resolve, 5));
    assert.ok(started);
    await send('要删除的队列'); await send('要修改的队列');
    const [first, second] = state.viewState.queue;
    await invoke('edit-queued', second.id);
    await invoke('save-queued', second.id, { 'edit-queued': '新的优先任务' });
    await invoke('promote-queued', second.id);
    assert.equal(state.viewState.queue[0].value, '新的优先任务');
    await invoke('delete-queued', first.id);
    await invoke('steer-queued', second.id);
    await current;
    assert.equal(cancelled, true);
    assert.equal(requests.length, 2);
    assert.equal(requests.at(-1).messages.at(-1).content, '新的优先任务');
    assert.deepEqual(state.viewState.queue, []);
    assert.equal(state.viewState.conversation.at(-1).content, '完成新请求');
  } finally { h.host.dispose(); }
});

test('deleting assistant replies discards their pending proposals but preserves applied document edits', async () => {
  const ai = JSON.parse(await readFile(new URL('../assets/plugins/infinite.ai.infplugin.json', import.meta.url)));
  let replies = [];
  const native = async () => replies.shift();
  const h = await harness(ai, { native });
  try {
    h.connections.setKey(h.id, 'provider', 'test-key');
    await h.host.configureAccess(h.id, { mode: 'agent', scope: 'document' });
    const state = h.host.state(h.id);
    const send = prompt => h.host.invoke(h.id, 'action', 'send', { values: { prompt } });
    const removeReply = async () => {
      const target = state.viewState.conversation.at(-1).id;
      await h.host.invoke(h.id, 'action', 'delete-message', { target, values: {} });
      await h.host.invoke(h.id, 'action', 'confirm-turn', { target, values: {} });
    };
    const proposal = (before, after) => [
      { choices: [{ message: { content: null, tool_calls: [{ id: 'write', type: 'function', function: { name: 'propose_edits', arguments: JSON.stringify({ summary: '修改', edits: [{ before, after, at: null }] }) } }] } }] },
      { choices: [{ finish_reason: 'stop', message: { content: '已生成建议' } }] },
    ];
    replies = proposal('原文', '新文'); await send('提出建议');
    assert.equal(state.proposals.size, 1);
    await removeReply();
    assert.equal(state.proposals.size, 0); assert.match(h.document().markdown, /原文/);
    h.host.setApproval(h.id, 'auto');
    replies = proposal('原文', '新文'); await send('应用修改');
    assert.match(h.document().markdown, /新文/);
    await removeReply();
    assert.match(h.document().markdown, /新文/);
    assert.equal(h.applied.length, 1);
  } finally { h.host.dispose(); }
});

test('model plans display live and survive completed conversation reloads', async () => {
  const ai = JSON.parse(await readFile(new URL('../assets/plugins/infinite.ai.infplugin.json', import.meta.url)));
  const steps = [{ description: '检查资料', status: 'completed' }, { description: '规划章节', status: 'pending' }];
  let callCount = 0, finish;
  const native = async () => {
    if (++callCount === 1) return { choices: [{ message: { content: null, tool_calls: [{ id: 'plan-1', type: 'function', function: { name: 'update_plan', arguments: JSON.stringify({ steps }) } }] } }] };
    return new Promise(resolve => { finish = () => resolve({ choices: [{ finish_reason: 'stop', message: { content: '计划已记录' } }] }); });
  };
  const h = await harness(ai, { native });
  try {
    h.connections.setKey(h.id, 'provider', 'test-key');
    await h.host.configureAccess(h.id, { mode: 'plan', scope: 'document' });
    const run = h.host.invoke(h.id, 'action', 'send', { values: { prompt: '制定计划' } });
    for (let i = 0; i < 100 && !finish; i++) await new Promise(resolve => setTimeout(resolve, 5));
    assert.ok(finish);
    const state = h.host.state(h.id);
    const live = state.trees.get('assistant').children[0].children.find(item => item.id?.startsWith('live-plan-'));
    assert.equal(live.text, '任务计划 · 1/2');
    assert.equal(live.children[1].status, 'pending');
    finish(); await run;
    assert.deepEqual(state.viewState.conversation.at(-1).plan, steps);
    const saved = state.viewState;
    h.host.deactivate(h.id); state.viewState = saved; await h.host.activate(h.id);
    assert.deepEqual(state.viewState.conversation.at(-1).plan, steps);
    assert.equal(h.applied.length, 0);
  } finally { h.host.dispose(); }
});

test('network status exposes only credential presence for declared connections', async () => {
  const h = await harness();
  try {
    assert.deepEqual(await h.rpc('network.status', { connection: 'provider' }), { configured: false });
    h.connections.setKey(h.id, 'provider', 'private-test-key');
    assert.deepEqual(await h.rpc('network.status', { connection: 'provider' }), { configured: true });
    await assert.rejects(h.rpc('network.status', { connection: 'unknown' }), /无权/);
  } finally { h.host.dispose(); }
});

test('confirmed conversation rollback reverses all applied changes before regeneration, including more than four groups', async () => {
  const ai = JSON.parse(await readFile(new URL('../assets/plugins/infinite.ai.infplugin.json', import.meta.url)));
  let replies = [], requests = [];
  const h = await harness(ai, { native: async request => { requests.push(request.body); return replies.shift(); } });
  const response = (before, after, id) => ({ choices: [{ message: { content: null, tool_calls: [{ id, type: 'function', function: { name: 'propose_edits', arguments: JSON.stringify({ summary: '迭代', edits: [{ before, after, at: null }] }) } }] } }] });
  try {
    const state = h.host.state(h.id), initial = h.document().markdown;
    h.connections.setKey(h.id, 'provider', 'test-key');
    await h.host.configureAccess(h.id, { mode: 'agent', scope: 'document' });
    h.host.setApproval(h.id, 'auto');
    const words = ['原文', '甲一', '甲二', '甲三', '甲四', '甲五'];
    replies = words.slice(1).map((word, index) => response(words[index], word, 'tool-' + index));
    replies.push({ choices: [{ finish_reason: 'stop', message: { content: '五组已应用' } }] });
    await h.host.invoke(h.id, 'action', 'send', { values: { prompt: '连续修改五次' } });
    const reply = state.viewState.conversation.at(-1);
    assert.equal(reply.changes.length, 5);
    assert.match(h.document().markdown, /甲五/);
    await h.host.invoke(h.id, 'action', 'regenerate-message', { target: reply.id, values: {} });
    assert.match(JSON.stringify(state.trees.get('assistant')), /撤销正文修改并重新生成/);
    const priorApplied = h.applied.length;
    replies = [{ choices: [{ finish_reason: 'stop', message: { content: '重新生成完成' } }] }];
    await h.host.undoConversationTurn(h.id, 'confirm-turn-undo', { target: reply.id, values: {} });
    assert.equal(h.document().markdown, initial);
    assert.equal(h.applied.length, priorApplied + 1); // one composed editor transaction
    assert.equal(state.viewState.conversation.at(-1).content, '重新生成完成');
    assert.ok(requests.at(-1).messages[0].content.includes('原文'));
    assert.ok(reply.changes.every(id => h.host.changes.get(id).status === 'undone'));
  } finally { h.host.dispose(); }
});

test('rollback failure on a hand-edited or changed document preserves the transcript and prevents regeneration', async () => {
  const ai = JSON.parse(await readFile(new URL('../assets/plugins/infinite.ai.infplugin.json', import.meta.url)));
  let calls = 0;
  const h = await harness(ai, { native: async () => ++calls === 1
    ? { choices: [{ message: { content: null, tool_calls: [{ id: 'write', type: 'function', function: { name: 'propose_edits', arguments: JSON.stringify({ summary: '修改', edits: [{ before: '原文', after: '新文', at: null }] }) } }] } }] }
    : { choices: [{ finish_reason: 'stop', message: { content: '已修改' } }] } });
  try {
    h.connections.setKey(h.id, 'provider', 'test-key');
    await h.host.configureAccess(h.id, { mode: 'agent', scope: 'document' }); h.host.setApproval(h.id, 'auto');
    const state = h.host.state(h.id);
    await h.host.invoke(h.id, 'action', 'send', { values: { prompt: '修改正文' } });
    const reply = state.viewState.conversation.at(-1), messages = structuredClone(state.viewState.conversation);
    h.document().markdown = h.document().markdown.replace('新文', '用户改写');
    h.change();
    await new Promise(resolve => setTimeout(resolve, 0));
    await h.host.invoke(h.id, 'action', 'regenerate-message', { target: reply.id, values: {} });
    const before = h.document().markdown;
    await assert.rejects(h.host.undoConversationTurn(h.id, 'confirm-turn-undo', { target: reply.id, values: {} }), /冲突|改变/);
    assert.equal(h.document().markdown, before);
    assert.deepEqual(state.viewState.conversation, messages);
    assert.equal(calls, 2);
    assert.match(JSON.stringify(state.trees.get('assistant')), /保留修改并重新生成/);
    h.document().documentRevision++; h.change();
    await new Promise(resolve => setTimeout(resolve, 0));
    await assert.rejects(h.host.undoConversationTurn(h.id, 'confirm-turn-undo', { target: reply.id, values: {} }), /失效|不属于/);
    assert.deepEqual(state.viewState.conversation, messages);
    assert.equal(calls, 2);
  } finally { h.host.dispose(); }
});

test('file side effect receipts survive conversation reload and warn that rollback only supports正文', async () => {
  const ai = JSON.parse(await readFile(new URL('../assets/plugins/infinite.ai.infplugin.json', import.meta.url)));
  let calls = 0, fileWrites = 0;
  const h = await harness(ai, {
    native: async () => ++calls === 1
      ? { choices: [{ message: { content: null, tool_calls: [{ id: 'file', type: 'function', function: { name: 'write_file', arguments: JSON.stringify({ path: 'notes.md', content: '测试', expected: null }) } }] } }] }
      : { choices: [{ finish_reason: 'stop', message: { content: '文件已保存' } }] },
    files: async args => {
      if (args.action === 'status') return { available: true, workspace: 'workspace' };
      if (args.action === 'write') { fileWrites++; return { applied: true, path: args.path, version: 'a'.repeat(64) }; }
      throw new Error('unexpected file action');
    },
  });
  try {
    h.connections.setKey(h.id, 'provider', 'test-key');
    await h.host.configureAccess(h.id, { mode: 'agent', scope: 'document' });
    const state = h.host.state(h.id);
    await h.host.invoke(h.id, 'action', 'send', { values: { prompt: '写文件' } });
    const reply = state.viewState.conversation.at(-1);
    assert.deepEqual(reply.effects, [{ kind: 'write_file', path: 'notes.md' }]);
    h.host.deactivate(h.id); state.viewState = null; await h.host.activate(h.id);
    const restored = state.viewState.conversation.at(-1);
    assert.deepEqual(restored.effects, reply.effects);
    await h.host.invoke(h.id, 'action', 'regenerate-message', { target: restored.id, values: {} });
    assert.match(JSON.stringify(state.trees.get('assistant')), /不能随对话自动撤销/);
    assert.ok(!JSON.stringify(state.trees.get('assistant')).includes('confirm-turn-undo'));
    await assert.rejects(h.host.undoConversationTurn(h.id, 'confirm-turn-undo', { target: restored.id, values: {} }), /没有完整/);
    assert.equal(fileWrites, 1);
  } finally { h.host.dispose(); }
});

test('rollback references survive mode switches, while a fork cannot undo the parent thread edits', async () => {
  const ai = JSON.parse(await readFile(new URL('../assets/plugins/infinite.ai.infplugin.json', import.meta.url)));
  let replies = [], requests = [];
  const h = await harness(ai, { native: async request => { requests.push(request.body); return replies.shift(); } });
  try {
    h.connections.setKey(h.id, 'provider', 'test-key');
    await h.host.configureAccess(h.id, { mode: 'agent', scope: 'document' }); h.host.setApproval(h.id, 'auto');
    const state = h.host.state(h.id), original = h.document().markdown;
    replies = [
      { choices: [{ message: { content: null, tool_calls: [{ id: 'write', type: 'function', function: { name: 'propose_edits', arguments: JSON.stringify({ summary: '修改', edits: [{ before: '原文', after: '新文', at: null }] }) } }] } }] },
      { choices: [{ finish_reason: 'stop', message: { content: '已提交修改' } }] },
    ];
    await h.host.invoke(h.id, 'action', 'send', { values: { prompt: '修改这一段' } });
    const thread = state.viewState.conversationId, reply = state.viewState.conversation.at(-1);
    const created = await h.host.invoke(h.id, 'action', 'fork-message', { target: reply.id, values: {} });
    await h.host.switchConversation(h.id, created.switchConversation);
    const fork = state.viewState.conversation.at(-1);
    assert.ok(fork.inheritedChanges); assert.ok(!fork.changes?.length);
    await h.host.invoke(h.id, 'action', 'regenerate-message', { target: fork.id, values: {} });
    await assert.rejects(h.host.undoConversationTurn(h.id, 'confirm-turn-undo', { target: fork.id, values: {} }), /没有完整/);
    assert.match(h.document().markdown, /新文/);
    await h.host.switchConversation(h.id, thread);
    await h.host.configureAccess(h.id, { mode: 'chat', scope: 'document' });
    await h.host.invoke(h.id, 'action', 'regenerate-message', { target: reply.id, values: {} });
    replies = [{ choices: [{ finish_reason: 'stop', message: { content: '只读新回复' } }] }];
    await h.host.undoConversationTurn(h.id, 'confirm-turn-undo', { target: reply.id, values: {} });
    assert.equal(h.document().markdown, original);
    assert.ok(!requests.at(-1).tools.some(tool => tool.function.name === 'propose_edits'));
  } finally { h.host.dispose(); }
});

test('regeneration after an error pauses previously queued follow-up requests', async () => {
  const ai = JSON.parse(await readFile(new URL('../assets/plugins/infinite.ai.infplugin.json', import.meta.url)));
  let calls = 0, rejectFirst;
  const h = await harness(ai, { native: async () => {
    if (++calls === 1) return new Promise((_, reject) => { rejectFirst = reject; });
    return { choices: [{ finish_reason: 'stop', message: { content: '完成 ' + calls } }] };
  } });
  try {
    h.connections.setKey(h.id, 'provider', 'test-key');
    const state = h.host.state(h.id);
    const run = h.host.invoke(h.id, 'action', 'send', { values: { prompt: '原请求' } });
    for (let i = 0; i < 100 && !rejectFirst; i++) await new Promise(resolve => setTimeout(resolve, 5));
    await h.host.invoke(h.id, 'action', 'send', { values: { prompt: '旧队列' } });
    rejectFirst(new Error('超时')); await run;
    await h.host.invoke(h.id, 'action', 'retry');
    assert.equal(calls, 2);
    assert.equal(state.viewState.queue[0].value, '旧队列');
    await h.host.invoke(h.id, 'action', 'continue-queue');
    assert.equal(calls, 3);
    assert.deepEqual(state.viewState.queue, []);
  } finally { h.host.dispose(); }
});

test('deleting a thread with rollback is user-confirmed and retains another thread', async () => {
  const ai = JSON.parse(await readFile(new URL('../assets/plugins/infinite.ai.infplugin.json', import.meta.url)));
  let calls = 0;
  const h = await harness(ai, { native: async () => ++calls === 1
    ? { choices: [{ message: { content: null, tool_calls: [{ id: 'write', type: 'function', function: { name: 'propose_edits', arguments: JSON.stringify({ summary: '修改', edits: [{ before: '原文', after: '新文', at: null }] }) } }] } }] }
    : { choices: [{ finish_reason: 'stop', message: { content: '完成' } }] } });
  try {
    h.connections.setKey(h.id, 'provider', 'test-key');
    await h.host.configureAccess(h.id, { mode: 'agent', scope: 'document' }); h.host.setApproval(h.id, 'auto');
    const state = h.host.state(h.id), original = h.document().markdown;
    await h.host.invoke(h.id, 'action', 'send', { values: { prompt: '第一会话的修改' } });
    const first = state.viewState.conversationId;
    await h.host.switchConversation(h.id, null);
    await h.host.invoke(h.id, 'action', 'send', { values: { prompt: '第二会话' } });
    const second = state.viewState.conversationId;
    assert.match(h.document().markdown, /新文/);
    await h.host.manageConversation(h.id, 'delete-undo', first);
    assert.equal(h.document().markdown, original);
    assert.equal(state.viewState.conversationId, second);
    assert.ok(!h.host.conversationHistory(h.id).options.some(item => item.id === first));
    assert.equal(state.viewState.conversation[0].content, '第二会话');
  } finally { h.host.dispose(); }
});
