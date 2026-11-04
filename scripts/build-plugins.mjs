import { build } from 'esbuild';
import { readFile, mkdir, writeFile, readdir, access, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { validatePackage } from '../web/plugins/manifest.js';
const paths = process.argv.slice(2), sources = [...paths];
if (!paths.length) for (const entry of await readdir('plugins', { withFileTypes: true })) {
  if (!entry.isDirectory()) continue;
  const directory = resolve('plugins', entry.name);
  try { await access(resolve(directory, 'manifest.json')); sources.push(directory); } catch { /* Documentation/SDK directories are not packages. */ }
}
await mkdir('assets/plugins', { recursive: true });
const catalog = [];
for (const directory of sources.sort()) {
  const manifest = JSON.parse(await readFile(resolve(directory, 'manifest.json'), 'utf8'));
  const result = await build({ entryPoints: [resolve(directory, 'src/index.js')], bundle: true, write: false,
    alias: { '@infinite-editor/plugin-sdk': resolve('packages/plugin-sdk/index.js') },
    platform: 'neutral', format: 'iife', globalName: 'InfinitePluginModule', target: 'es2020', minify: false });
  const source = result.outputFiles[0].text;
  const pkg = { format: 'infinite-plugin', formatVersion: 1, manifest, entry: 'plugin.js', files: { 'plugin.js': source },
    integrity: { 'plugin.js': createHash('sha256').update(source).digest('hex') } };
  await validatePackage(pkg);
  const name = `${manifest.id}.infplugin.json`, output = resolve('assets/plugins', name);
  await writeFile(output, JSON.stringify(pkg, null, 2) + '\n'); catalog.push(name);
  console.log(`${manifest.id} ${manifest.version} → ${output}`);
}
if (!paths.length) {
  let previous = [];
  try { previous = JSON.parse(await readFile('assets/plugins/catalog.json', 'utf8')); } catch { /* First build. */ }
  if (Array.isArray(previous)) for (const name of previous) {
    if (typeof name === 'string' && /^[a-z][a-z0-9.-]+\.infplugin\.json$/.test(name) && !catalog.includes(name)) await rm(resolve('assets/plugins', name), { force: true });
  }
  await writeFile('assets/plugins/catalog.json', JSON.stringify(catalog, null, 2) + '\n');
}
