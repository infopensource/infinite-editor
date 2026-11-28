import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

function setup() {
  const dom = new JSDOM(`<div id="package-browser" data-revision="7" data-selected-folder="notes/"><div data-package-folder="notes/"><span id="target">notes</span></div><input id="package-add-files"></div><button draggable="true" data-workspace-path="/workspace/photo.png">photo.png</button>`, { runScripts: 'outside-only' });
  const messages = [];
  dom.window.dioxus = { send: message => messages.push(message) };
  dom.window.eval(`(async () => { ${readFileSync(new URL('./package_explorer.js', import.meta.url), 'utf8')} })()`);
  const transfer = (values = {}, files = []) => ({
    files, getData: key => values[key] ?? '', setData: (key, value) => { values[key] = value; }, values,
  });
  const dispatch = (type, target, dataTransfer) => {
    const event = new dom.window.Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'dataTransfer', { value: dataTransfer });
    target.dispatchEvent(event);
    return event;
  };
  return { dom, messages, transfer, dispatch };
}

test('workspace rows synchronously provide paths, and dropping copies to the target folder', () => {
  const { dom, messages, transfer, dispatch } = setup();
  const data = transfer();
  dispatch('dragstart', dom.window.document.querySelector('[draggable]'), data);
  assert.equal(data.values['application/x-infinite-workspace-file'], '/workspace/photo.png');
  let opened = false;
  dom.window.document.addEventListener('drop', () => { opened = true; });
  const event = dispatch('drop', dom.window.document.getElementById('target'), data);
  assert.equal(event.defaultPrevented, true);
  assert.equal(opened, false);
  assert.deepEqual(JSON.parse(JSON.stringify(messages)), [{ prefix: 'notes/', revision: 7, paths: ['/workspace/photo.png'] }]);
  dom.window.__infinitePackageExplorerAbort.abort(); dom.window.close();
});

test('OS file URLs use package import and never propagate to document opening', () => {
  const { dom, messages, transfer, dispatch } = setup();
  dispatch('drop', dom.window.document.getElementById('package-browser'), transfer({ 'text/uri-list': 'file:///tmp/a%20b.png' }));
  assert.deepEqual(JSON.parse(JSON.stringify(messages)), [{ prefix: '', revision: 7, uris: 'file:///tmp/a%20b.png' }]);
  dom.window.document.getElementById('package-browser').dataset.busy = 'true';
  dispatch('drop', dom.window.document.getElementById('target'), transfer({ 'text/uri-list': 'file:///tmp/ignored.png' }));
  assert.equal(messages.length, 1);
  dom.window.__infinitePackageExplorerAbort.abort(); dom.window.close();
});

test('browser files retain binary contents and session when reading completes', async () => {
  const { dom, messages, transfer, dispatch } = setup();
  let resolveBytes;
  const file = { name: 'photo.png', size: 3, arrayBuffer: () => new Promise(resolve => { resolveBytes = resolve; }) };
  dispatch('drop', dom.window.document.getElementById('target'), transfer({}, [file]));
  dom.window.document.getElementById('package-browser').dataset.revision = '8';
  resolveBytes(Uint8Array.from([0, 255, 3]).buffer);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(JSON.parse(JSON.stringify(messages)), [{ prefix: 'notes/', revision: 7, files: [{ name: 'photo.png', content: 'AP8D' }] }]);
  dom.window.__infinitePackageExplorerAbort.abort(); dom.window.close();
});
