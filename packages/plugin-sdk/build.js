import { build } from 'esbuild';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { validateManifest, validatePackage, sha256 } from './manifest.js';

/** Bundle one plugin using its own dependencies, without editor host sources. */
export async function buildPlugin({ directory = process.cwd(), outDir } = {}) {
  directory = resolve(directory);
  outDir = resolve(directory, outDir ?? 'dist');
  const manifest = validateManifest(JSON.parse(await readFile(resolve(directory, 'manifest.json'), 'utf8')));
  let project;
  try {
    project = JSON.parse(await readFile(resolve(directory, 'package.json'), 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  if (project && project.version !== manifest.version) {
    throw new Error('package.json 与 manifest.json 的插件版本必须一致');
  }
  const result = await build({
    absWorkingDir: directory,
    entryPoints: ['src/index.js'],
    bundle: true,
    write: false,
    platform: 'neutral',
    format: 'iife',
    globalName: 'InfinitePluginModule',
    target: 'es2020',
    minify: false,
  });
  const source = result.outputFiles[0].text;
  const pkg = await validatePackage({
    format: 'infinite-plugin', formatVersion: 1, manifest, entry: 'plugin.js',
    files: { 'plugin.js': source },
    integrity: { 'plugin.js': await sha256(source) },
  });
  const name = `${manifest.id}.infplugin.json`;
  const output = resolve(outDir, name);
  await mkdir(outDir, { recursive: true });
  await writeFile(output, JSON.stringify(pkg, null, 2) + '\n');
  return { name, output, manifest };
}
