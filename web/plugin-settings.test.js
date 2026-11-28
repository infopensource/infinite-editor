import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { createPluginSettings, modelIds } from './plugins/settings.js';
import { ConnectionBroker } from './plugins/connections.js';

test('model discovery preserves every API model, including lists over 60 items', () => {
  const items = Array.from({ length: 230 }, (_, i) => ({ id: `model-${i}` }));
  assert.equal(modelIds({ data: [...items, items[0], {}, null] }).length, 230);
  assert.throws(() => modelIds({ error: 'bad' }), /模型列表/);
});
test('settings discover against unsaved connection values, filter models and save the selected ID', async () => {
  const dom = new JSDOM('<body></body>'); const old = globalThis.document; globalThis.document = dom.window.document;
  try {
    const manifest = { id: 'example.ai', settings: [{ id: 'model', title: '模型', type: 'string', default: 'old' }],
      connections: [{ id: 'provider', title: 'AI', defaultBase: 'https://old.example/v1', routes: [{ path: '/models', method: 'GET' }] }] };
    const requests = []; let saved = false;
    const broker = new ConnectionBroker({ native: () => async data => { requests.push(data); return { data: Array.from({ length: 125 }, (_, i) => ({ id: `model-${i}` })) }; } });
    const form = createPluginSettings({ manifest, connections: broker, onSave: async () => { saved = true; } }); document.body.append(form);
    form.querySelector('input[type=url]').value = 'https://new.example/v1'; form.querySelector('input[type=password]').value = 'draft-key';
    const refresh = [...form.querySelectorAll('button')].find(el => el.textContent === '获取全部模型'); refresh.click();
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(requests[0].url, 'https://new.example/v1/models'); assert.equal(requests[0].key, 'draft-key');
    assert.equal(broker.getConfig(manifest).bases.provider, 'https://old.example/v1'); assert.equal(broker.hasKey(manifest.id, 'provider'), false);
    const list = form.querySelector('select'); assert.equal(list.options.length, 125);
    const search = form.querySelector('input[type=search]'); search.value = 'model-124'; search.dispatchEvent(new dom.window.Event('input'));
    assert.equal(list.options.length, 1); list.value = 'model-124'; list.dispatchEvent(new dom.window.Event('change'));
    [...form.querySelectorAll('button')].find(el => el.textContent === '保存并应用').click(); await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(saved, true); assert.equal(broker.getConfig(manifest).settings.model, 'model-124'); assert.equal(broker.hasKey(manifest.id, 'provider'), true);
  } finally { globalThis.document = old; dom.window.close(); }
});
