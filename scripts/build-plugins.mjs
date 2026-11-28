import { readFile, mkdir, writeFile, readdir, access, rm, copyFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPlugin } from '../packages/plugin-sdk/build.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const destination = resolve(root, 'assets/plugins');
const paths = process.argv.slice(2), sources = paths.map(path => resolve(path));
if (!paths.length) for (const entry of await readdir(resolve(root, 'plugins'), { withFileTypes: true })) {
  if (!entry.isDirectory()) continue;
  const directory = resolve(root, 'plugins', entry.name);
  try { await access(resolve(directory, 'manifest.json')); sources.push(directory); } catch { /* Documentation/SDK directories are not packages. */ }
}
await mkdir(destination, { recursive: true });
const catalog = [];
for (const directory of sources.sort()) {
  const { name, output: built, manifest } = await buildPlugin({ directory });
  if (catalog.includes(name)) throw new Error(`重复插件标识：${manifest.id}`);
  const output = resolve(destination, name);
  await copyFile(built, output);
  catalog.push(name);
  console.log(`${manifest.id} ${manifest.version} → ${output}`);
}
if (!paths.length) {
  let previous = [];
  try { previous = JSON.parse(await readFile(resolve(destination, 'catalog.json'), 'utf8')); } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  if (Array.isArray(previous)) for (const name of previous) {
    if (typeof name === 'string' && /^[a-z][a-z0-9.-]+\.infplugin\.json$/.test(name) && !catalog.includes(name)) await rm(resolve(destination, name), { force: true });
  }
  await writeFile(resolve(destination, 'catalog.json'), JSON.stringify(catalog, null, 2) + '\n');
}
