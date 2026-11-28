import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildPlugin } from '../packages/plugin-sdk/build.js';
import { PluginHost } from './plugins/host.js';
import { PluginRegistry } from './plugins/registry.js';
import { ConnectionBroker } from './plugins/connections.js';

test('a pure Python extension builds, registers a command, reads the document and stops with its owner', async t => {
  const outDir = await mkdtemp(join(tmpdir(), 'infinite-python-extension-'));
  t.after(() => rm(outDir, { recursive: true, force: true }));
  const result = await buildPlugin({ directory: new URL('../examples/plugins/python-tools/', import.meta.url).pathname, outDir });
  const pkg = JSON.parse(await readFile(result.output, 'utf8'));
  const values = new Map(), storage = { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) };
  const registry = new PluginRegistry(storage); await registry.load(); await registry.install(pkg); registry.enable(pkg.manifest.id, true);
  let child;
  const target = { InfinitePluginNative: {
    spawn(command, args, receive, exited) {
      child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'] });
      let buffer = '';
      child.stdout.setEncoding('utf8'); child.stdout.on('data', value => { buffer += value; let end; while ((end = buffer.indexOf('\n')) >= 0) { const line = buffer.slice(0, end); buffer = buffer.slice(end + 1); receive(JSON.parse(line)); } });
      const ready = new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
      child.on('exit', () => exited(new Error('Backend exited')));
      return { ready, postMessage: value => child.stdin.write(JSON.stringify(value) + '\n'), dispose: () => child.kill() };
    },
  } };
  const markdown = '# 中文😀\n\n正文';
  const host = new PluginHost({ target, registry, storage, connections: new ConnectionBroker({ storage }), editor: { snapshot: () => ({ documentRevision: 1, editRevision: 1, markdown, selection: { anchor: 0, head: 0 } }) } });
  t.after(() => { host.dispose(); child?.kill(); });
  assert.equal(await host.executeCommand('example.python-tools.inspect'), Array.from(markdown).length);
  assert.equal(host.state(pkg.manifest.id).notice, `Python 统计：${Array.from(markdown).length} 个字符`);
  const exited = new Promise(resolve => child.once('exit', resolve));
  registry.enable(pkg.manifest.id, false); await exited;
  assert.equal(host.extensionCommands.size, 0);
});
