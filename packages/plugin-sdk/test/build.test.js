import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readFile, writeFile, rm, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { runInNewContext } from 'node:vm';
import { buildPlugin } from '../build.js';
import { validatePackage, sha256, LIMITS } from '../manifest.js';

const manifest = () => ({
  name: 'standalone', publisher: 'example', displayName: '独立插件', version: '1.0.0', main: 'src/index.js',
  description: '构建测试', engines: { infinite: '^2.0.0' }, infinite: { permissions: [] },
});
async function project(t, source = 'export function activate() { return "ready"; }') {
  const directory = await mkdtemp(join(tmpdir(), 'infinite plugin-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await mkdir(join(directory, 'src'));
  await writeFile(join(directory, 'package.json'), JSON.stringify(manifest()));
  await writeFile(join(directory, 'src/index.js'), source);
  return directory;
}

test('an external plugin bundles its own dependency and passes the host package contract', async t => {
  const directory = await project(t, 'import { value } from "local-dependency"; export function activate() { return value; }');
  const dependency = join(directory, 'node_modules/local-dependency');
  await mkdir(dependency, { recursive: true });
  await writeFile(join(dependency, 'package.json'), JSON.stringify({ name: 'local-dependency', type: 'module', main: 'index.js' }));
  await writeFile(join(dependency, 'index.js'), 'export const value = "plugin-local dependency";');
  const { name, output } = await buildPlugin({ directory });
  assert.equal(name, 'example.standalone.infplugin.json');
  assert.equal(output, join(directory, 'dist', name));
  const pkg = await validatePackage(JSON.parse(await readFile(output, 'utf8')));
  assert.equal(pkg.integrity['plugin.js'], await sha256(pkg.files['plugin.js']));
  const context = { module: { exports: {} } }; context.exports = context.module.exports;
  runInNewContext(pkg.files['plugin.js'], context);
  assert.equal(context.module.exports.activate(), 'plugin-local dependency');
  pkg.files['plugin.js'] += '\n// altered';
  await assert.rejects(validatePackage(pkg), /完整性/);
});

test('invalid permissions and incompatible API versions fail before producing a package', async t => {
  const directory = await project(t);
  await writeFile(join(directory, 'package.json'), JSON.stringify({ ...manifest(), infinite: { permissions: ['unknown'] } }));
  await assert.rejects(buildPlugin({ directory }), /权限/);
  await assert.rejects(access(join(directory, 'dist')));
  await writeFile(join(directory, 'package.json'), JSON.stringify({ ...manifest(), engines: { infinite: '^3.0.0' } }));
  await assert.rejects(buildPlugin({ directory }), /不兼容/);
  await assert.rejects(access(join(directory, 'dist')));
});

test('source size limits are enforced by the standalone builder', async t => {
  const directory = await project(t, `export const value = ${JSON.stringify('x'.repeat(LIMITS.sourceBytes + 1))}; export function activate() { return value; }`);
  await assert.rejects(buildPlugin({ directory }), /入口或校验值/);
  await assert.rejects(access(join(directory, 'dist')));
});

test('the CLI uses the plugin working directory and accepts a custom output directory', async t => {
  const directory = await project(t);
  const cli = fileURLToPath(new URL('../bin/build.mjs', import.meta.url));
  const run = promisify(execFile);
  const { stdout } = await run(process.execPath, [cli, '--out-dir', 'release packages'], { cwd: directory });
  assert.match(stdout, /example.standalone 1\.0\.0/);
  const output = join(directory, 'release packages/example.standalone.infplugin.json');
  await validatePackage(JSON.parse(await readFile(output, 'utf8')));
  await assert.rejects(run(process.execPath, [cli, '--out-dir'], { cwd: directory }), /Usage:/);
});
