import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { JSDOM } from 'jsdom';
import { PluginHost } from './plugins/host.js';
import { PluginRegistry } from './plugins/registry.js';
import { ConnectionBroker } from './plugins/connections.js';
import { sha256, manifestFromPackage } from '../packages/plugin-sdk/manifest.js';
import { installWorkbench } from './plugins/workbench.js';

const memory = () => { const data = new Map(); return { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value), removeItem: key => data.delete(key) }; };
async function extension(id, source, extra = {}) {
  const [publisher, name] = id.split('.');
  const manifest = manifestFromPackage({ publisher, name, version: '1.0.0', engines: { infinite: '^2.0.0' }, ...extra });
  return { format: 'infinite-plugin', formatVersion: 2, manifest, entry: 'plugin.js', files: { 'plugin.js': source }, integrity: { 'plugin.js': await sha256(source) } };
}
async function harness(t, packages) {
  const dom = new JSDOM('<main class="word-shell"><div class="ribbon-panel"></div><div id="slot"></div><footer></footer></main>', { url: 'https://editor.example/' });
  const storage = memory(), registry = new PluginRegistry(storage); await registry.load();
  for (const pkg of packages) { await registry.install(pkg); registry.enable(pkg.manifest.id, true); }
  let snapshot = { documentRevision: 1, editRevision: 1, name: 'test.md', markdown: '标题😀\r\n正文', selection: { anchor: 0, head: 4 } };
  const edits = [];
  const editor = { snapshot: () => structuredClone(snapshot), apply(expected, changes) {
    if (expected.editRevision !== snapshot.editRevision) return { ok: false };
    edits.push(changes);
    for (const edit of [...changes].reverse()) snapshot.markdown = snapshot.markdown.slice(0, edit.from) + edit.insert + snapshot.markdown.slice(edit.to);
    snapshot.editRevision++; return { ok: true, changed: true };
  } };
  const connections = new ConnectionBroker({ storage });
  const host = new PluginHost({ target: dom.window, registry, storage, editor, connections });
  t.after(() => { host.dispose(); dom.window.close(); });
  return { host, dom, registry, storage, edits, snapshot: () => snapshot };
}

test('owner-bound SDK imports edit Unicode Markdown atomically and reject a stale edit', async t => {
  const pkg = await extension('example.edit', `const infinite = require('@infinite-editor/plugin-sdk');
    exports.activate = context => {
      const editor = infinite.window.activeTextEditor;
      context.subscriptions.push(infinite.commands.registerCommand('example.edit.replace', () => editor.edit(edit => {
        edit.replace(new infinite.Range(0,0,0,2), '新标题');
        edit.insert(new infinite.Position(1,2), '。');
      })));
      return { api: infinite, context };
    };`);
  const h = await harness(t, [pkg]); await h.host.activate(pkg.manifest.id);
  const api = h.host.state(pkg.manifest.id).runtime.exports.api;
  assert.equal(api.window.activeTextEditor.document.getText(api.window.activeTextEditor.selection), '标题😀');
  assert.equal(api.window.activeTextEditor.document.lineAt(0).text, '标题😀');
  assert.equal(api.window.activeTextEditor.document.offsetAt(new api.Position(1, 0)), 6);
  assert.equal(await h.host.executeCommand('example.edit.replace'), true);
  assert.equal(h.snapshot().markdown, '新标题😀\r\n正文。'); assert.equal(h.edits.length, 1);
  assert.equal(await h.host.executeCommand('example.edit.replace'), false);
  const editor = api.window.activeTextEditor;
  await assert.rejects(async () => editor.edit(edit => edit.delete(new api.Range(0, 4, 0, 5))), /Unicode/);
});

test('dependent extensions reuse exports and command disposables unregister immediately', async t => {
  const a = await extension('example.service', `const infinite=require('@infinite-editor/plugin-sdk');exports.activate=()=>{
    const command=infinite.commands.registerCommand('example.service.read',()=>infinite.context.pluginId);
    return { owner:infinite.context.pluginId, command };
  };`);
  const b = await extension('example.client', `const infinite=require('@infinite-editor/plugin-sdk');exports.activate=async()=>{
    const service=await infinite.extensions.getExtension('example.service').activate();
    return {service, owner:infinite.context.pluginId, read:()=>infinite.commands.executeCommand('example.service.read')};
  };`, { extensionDependencies: ['example.service'] });
  const h = await harness(t, [a, b]); await h.host.activate('example.client');
  const client = h.host.state('example.client').runtime.exports;
  assert.equal(client.owner, 'example.client'); assert.equal(client.service.owner, 'example.service');
  assert.equal(await client.read(), 'example.service');
  client.service.command.dispose(); await assert.rejects(client.read(), /未知命令/);
  h.host.deactivate('example.client'); assert.equal(h.host.state('example.service').status, 'active');
});

test('dependency cycles fail explicitly instead of leaving activation pending', async t => {
  const source = 'exports.activate=()=>{};';
  const h = await harness(t, [await extension('example.first', source, { extensionDependencies: ['example.second'] }), await extension('example.second', source, { extensionDependencies: ['example.first'] })]);
  await assert.rejects(h.host.activate('example.first'), /依赖循环/);
  assert.equal(h.host.state('example.first').status, 'faulted');
});

test('DOM mounts survive page replacement and subscriptions remove UI and styles on disable', async t => {
  const pkg = await extension('example.dom', `const infinite=require('@infinite-editor/plugin-sdk');exports.activate=context=>{
    infinite.dom.document.body.dataset.extended='yes';
    context.subscriptions.push(infinite.dom.injectStyle('#slot{color:red}'), infinite.dom.mount('#slot',root=>{root.textContent='插件按钮';}));
    return infinite;
  };`);
  const h = await harness(t, [pkg]); await h.host.activate(pkg.manifest.id);
  const document = h.dom.window.document;
  assert.equal(document.body.dataset.extended, 'yes'); assert.equal(document.querySelector('#slot').textContent, '插件按钮');
  const next = document.createElement('div'); next.id = 'slot'; document.querySelector('#slot').replaceWith(next);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(next.textContent, '插件按钮'); assert.equal(document.querySelectorAll('[data-extension="example.dom"]').length, 2);
  h.registry.enable(pkg.manifest.id, false);
  assert.equal(next.textContent, ''); assert.equal(document.querySelector('style[data-extension]'), null);
});

test('tree providers, custom webviews and contributed buttons use the same public API', async t => {
  const pkg = await extension('example.views', `const infinite=require('@infinite-editor/plugin-sdk');exports.activate=context=>{
    context.subscriptions.push(infinite.commands.registerCommand('example.views.hello',()=>{infinite.dom.document.body.dataset.clicked='yes';}));
    infinite.window.registerTreeDataProvider('items',{getChildren:()=>['one'],getTreeItem:value=>new infinite.TreeItem(value)});
    infinite.window.registerWebviewViewProvider('custom',{resolveWebviewView:view=>{view.webview.html='<button>自定义界面</button>';}});
    return infinite;
  };`, { contributes: { commands: [{ command: 'example.views.hello', title: '插件按钮' }], menus: { toolbar: [{ command: 'example.views.hello' }] }, views: { explorer: [{ id: 'items', name: '列表' }, { id: 'custom', name: '自定义', type: 'webview' }] } } });
  const h = await harness(t, [pkg]), workbench = installWorkbench({ host: h.host, target: h.dom.window }); t.after(() => workbench.dispose());
  h.dom.window.document.querySelector('[data-command="example.views.hello"]').click();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(h.dom.window.document.body.dataset.clicked, 'yes');
  const state = h.host.state(pkg.manifest.id);
  assert.equal(state.nativeViews.get('items').textContent, 'one');
  assert.match(state.nativeViews.get('custom').querySelector('iframe').srcdoc, /自定义界面/);
  h.host.deactivate(pkg.manifest.id); assert.equal(state.nativeViews.size, 0);
});

test('installed v1 packages migrate without evaluating old code or losing user choices', async () => {
  const storage = memory(), catalog = new Map(), saved = [];
  for (const name of ['example.document-tools', 'infinite.ai']) {
    const pkg = JSON.parse(await readFile(new URL(`../assets/plugins/${name}.infplugin.json`, import.meta.url)));
    catalog.set(name, pkg);
    const code = 'throw new Error("OLD RUNTIME MUST NOT RUN");';
    const old = { ...pkg, formatVersion: 1, manifest: { ...pkg.manifest, apiVersion: 1, engines: { infinite: '^1.9.0' }, version: name === 'infinite.ai' ? '1.9.0' : '1.1.0' }, files: { 'plugin.js': code }, integrity: { 'plugin.js': await sha256(code) } };
    const grants = pkg.manifest.permissions.filter(permission => permission !== 'document.propose');
    saved.push({ package: old, enabled: true, grants });
    storage.setItem(`infinite-editor.plugin-config.${name}`, JSON.stringify({ settings: { model: 'chosen' } }));
    storage.setItem(`infinite-editor.plugin-preferences.${name}`, '{"approval":"auto","externalAuto":true}');
  }
  storage.setItem('infinite-editor.plugins.v2', JSON.stringify({ permissionsPolicy: 1, entries: saved, removed: ['example.removed'] }));
  const registry = new PluginRegistry(storage); await registry.load(catalog);
  assert.equal(registry.warning, undefined); assert.equal(registry.entries.size, 2);
  for (const item of saved) {
    const id = item.package.manifest.id, next = registry.entries.get(id);
    assert.equal(next.enabled, true); assert.deepEqual(next.grants, item.grants); assert.equal(next.package.formatVersion, 2);
    assert.equal(JSON.parse(storage.getItem(`infinite-editor.plugin-config.${id}`)).settings.model, 'chosen');
    assert.equal(JSON.parse(storage.getItem(`infinite-editor.plugin-preferences.${id}`)).approval, 'auto');
  }
  assert.ok(registry.removed.has('example.removed'));
  assert.equal(storage.getItem('infinite-editor.plugins.v2').includes('OLD RUNTIME'), false);
  const reloaded = new PluginRegistry(storage); await reloaded.load(); assert.equal(reloaded.entries.size, 2);
});
