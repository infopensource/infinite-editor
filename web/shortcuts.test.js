import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { bindingIndex, defaultBindings, displayKey, keyError, shortcutCommands, shortcutKey, shortcutStorageKey } from './shortcut_keys.js';
import { installShortcuts } from './shortcuts.js';

test('defaults are unique and portable, IME and reserved text keys stay available', () => {
  for (const mac of [false, true]) for (const desktop of [false, true]) {
    const commands = shortcutCommands({ mac, desktop });
    const index = bindingIndex(commands, defaultBindings(commands), mac);
    assert.equal(index.get('Mod+S').id, 'save');
    assert.equal(index.has('Mod+N'), desktop);
    assert.equal(displayKey('Mod+S', mac), mac ? '⌘+S' : 'Ctrl+S');
  }
  assert.equal(shortcutKey({ key: '*', ctrlKey: true, shiftKey: true }, false), 'Mod+Shift+8');
  assert.equal(shortcutKey({ key: 'b', metaKey: true }, true), 'Mod+B');
  assert.equal(shortcutKey({ key: 'b', ctrlKey: true, getModifierState: () => true }, false), '');
  assert.equal(shortcutKey({ key: 's', ctrlKey: true, isComposing: true }, false), '');
  for (const key of ['Mod+A', 'Mod+C', 'Mod+X', 'Mod+V', 'Mod+W', 'Alt+F4', 'B', 'Shift+1', 'Mod+Mod+K', 'Mod+']) assert.ok(keyError(key, false), key);
});

function fixture(stored) {
  const { window } = new JSDOM(`<div class="word-shell"><button id="title-save" data-shortcut-command="save" title="保存"></button>
    <div id="infinite-prosemirror-host"><div class="ProseMirror"></div></div>
    <div id="markdown-editor-host"><div class="cm-content"></div></div>
    <input id="other"><div class="page-furniture-text-editor"></div></div>`, { url: 'https://example.test/' });
  const doc = window.document, calls = [];
  window.HTMLDialogElement.prototype.showModal = function() { this.open = true; };
  window.HTMLDialogElement.prototype.close = function() { this.dispatchEvent(new window.Event('close')); };
  const find = selector => doc.querySelector(selector);
  if (stored) window.localStorage.setItem(shortcutStorageKey, stored);
  window.InfiniteWysiwygEditor = { command: (_, id) => calls.push('rich:' + id) };
  window.InfiniteMarkdownEditor = { command: id => calls.push('md:' + id) };
  find('.page-furniture-text-editor').addEventListener('infinite-local-command', event => calls.push('local:' + event.detail));
  find('#title-save').onclick = () => calls.push('save');
  const api = installShortcuts(window);
  function press(selector, key, extra = {}) {
    return find(selector).dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ctrlKey: true, ...extra }));
  }
  return { window, find, api, calls, press };
}

test('rebinding suppresses old editor keymaps and follows editor focus without leaking across dialogs', () => {
  const { window, find, api, calls, press } = fixture();
  api.open();
  const edit = '[data-command=bold] .shortcut-slots button';
  find(edit).click(); press(edit, 'i');
  assert.match(find('.shortcut-message').textContent, /斜体/);
  find('.shortcut-message button').click();
  find('[data-action=apply]').click();
  assert.equal(api.caption('italic'), '');
  assert.equal(api.caption('bold'), 'Ctrl+I');
  press('.ProseMirror', 'i'); press('.cm-content', 'i'); press('.page-furniture-text-editor', 'i');
  assert.equal(press('.ProseMirror', 'b'), false);
  press('#other', 'i'); press('.ProseMirror', 's', { isComposing: true });
  press('.ProseMirror', 's', { repeat: true }); press('.ProseMirror', 's');
  api.open(); press('#shortcut-dialog input', 's');
  find('[data-action=reset]').click(); find('[data-action=cancel]').click();
  assert.equal(api.caption('italic'), '');
  assert.deepEqual(calls, ['rich:bold', 'md:bold', 'local:bold', 'save']);
  const reload = fixture(window.localStorage.getItem(shortcutStorageKey));
  assert.equal(reload.api.caption('bold'), 'Ctrl+I');
  reload.api.open(); reload.find('[data-action=reset]').click(); reload.find('[data-action=apply]').click();
  assert.equal(reload.api.caption('bold'), 'Ctrl+B');
  reload.window.close(); window.close();
});

test('malformed or conflicting storage fails atomically', () => {
  for (const stored of ['{', JSON.stringify({ version: 1, bindings: { save: ['Mod+B'], bold: ['Mod+B'] } })]) {
    const { api, window } = fixture(stored);
    assert.equal(api.caption('save'), 'Ctrl+S');
    window.close();
  }
});

test('table-only bindings do not run outside tables or reactivate a displaced text shortcut', () => {
  const bindings = defaultBindings(shortcutCommands());
  bindings['table_edit:row-after'] = bindings.link;
  bindings.link = [];
  const { window, calls, press } = fixture(JSON.stringify({ version: 1, bindings }));
  const bridge = window.document.createElement('input');
  bridge.id = 'table-context-bridge';
  window.document.body.append(bridge);
  assert.equal(press('.ProseMirror', 'k'), false);
  bridge.value = 'true';
  press('.cm-content', 'k'); press('.ProseMirror', 'k');
  assert.deepEqual(calls, ['rich:table_edit:row-after']);
  window.close();
});

test('adding aliases and clearing a binding preserves other keys, zoom and title hints', () => {
  const { window, find, api, press, calls } = fixture();
  const slider = window.document.createElement('input');
  slider.className = 'zoom-slider';
  find('.word-shell').append(slider);
  window.addEventListener('infinite-zoom-command', event => calls.push(event.detail));
  api.open();
  const add = '[data-command=save] .shortcut-slots > button';
  find(add).click(); press(add, 's', { shiftKey: true });
  find('[data-command=save] .shortcut-slots span button + button').click();
  find('[data-action=apply]').click();
  assert.equal(find('#title-save').title, '保存 (Ctrl+Shift+S)');
  press('.cm-content', 's');
  press('.cm-content', 's', { shiftKey: true });
  press('.ProseMirror', '+', { shiftKey: true });
  press('.ProseMirror', '-');
  press('.ProseMirror', '0');
  assert.deepEqual(calls, ['save', 'zoom_in', 'zoom_out', 'zoom_reset']);
  window.close();
});

test('imports are staged, conflicting files are rejected, plugin overlap is announced', async () => {
  const { window, api, find, press } = fixture();
  window.InfinitePluginShortcuts = { keys: () => new Map([['Mod+G', '示例插件操作']]) };
  api.open();
  const file = find('[type=file]');
  const bindings = defaultBindings(shortcutCommands());
  const load = async () => {
    Object.defineProperty(file, 'files', { configurable: true, value: [
      { size: 2000, text: async () => JSON.stringify({ version: 1, bindings }) },
    ] });
    await file.onchange();
  };
  bindings.save = ['Mod+B'];
  await load();
  assert.match(find('.shortcut-message').textContent, /加粗/);
  bindings.save = ['Mod+Shift+S'];
  await load();
  assert.equal(api.caption('save'), 'Ctrl+S');
  const add = '[data-command=bold] .shortcut-slots > button';
  find(add).click();
  press(add, 'g');
  assert.match(find('.shortcut-message').textContent, /示例插件操作/);
  find('[data-action=apply]').click();
  assert.equal(api.caption('save'), 'Ctrl+Shift+S');
  assert.equal(api.caption('bold'), 'Ctrl+B / Ctrl+G');
  window.close();
});
