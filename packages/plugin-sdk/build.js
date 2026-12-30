import { build } from 'esbuild';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { manifestFromPackage, validatePackage, sha256 } from './manifest.js';

/** Bundle one plugin using its own dependencies, without editor host sources. */
export async function buildPlugin({ directory = process.cwd(), outDir } = {}) {
  directory = resolve(directory);
  outDir = resolve(directory, outDir ?? 'dist');
  const project = JSON.parse(await readFile(resolve(directory, 'package.json'), 'utf8'));
  const manifest = manifestFromPackage(project);
  let input = { entryPoints: [project.main || 'src/index.js'] };
  if (project.infinite?.backend) {
    const backend = project.infinite.backend;
    if (typeof backend.command !== 'string' || !backend.command || !Array.isArray(backend.args ?? []) || (backend.args ?? []).some(arg => typeof arg !== 'string')) throw new Error('后台程序声明无效');
    const args = [...(backend.args ?? [])];
    if (backend.script) args.push(await readFile(resolve(directory, backend.script), 'utf8'));
    input = { stdin: { contents: `import { process } from '@infinite-editor/plugin-sdk'; export function activate() { return process.connect(${JSON.stringify(backend.command)}, ${JSON.stringify(args)}); }`, resolveDir: directory, sourcefile: 'extension-backend.js', loader: 'js' } };
  }
  // Browser extensions can bundle local styles, templates and browser shims.
  const browser = project.browser && typeof project.browser === 'object';
  const result = await build({
    absWorkingDir: directory,
    ...input,
    bundle: true,
    write: false,
    platform: browser ? 'browser' : 'neutral',
    loader: { '.css': 'text', '.xml': 'text', '.csl': 'text' },
    alias: browser ? Object.fromEntries(Object.entries(project.browser)
      .filter(([key, value]) => !key.startsWith('.') && typeof value === 'string' && value.startsWith('./'))
      .map(([key, value]) => [key, resolve(directory, value)])) : undefined,
    format: 'cjs',
    external: ['@infinite-editor/plugin-sdk'],
    target: 'es2020',
    minify: Boolean(browser),
  });
  const source = result.outputFiles[0].text;
  const pkg = await validatePackage({
    format: 'infinite-plugin', formatVersion: 2, manifest, entry: 'plugin.js',
    files: { 'plugin.js': source },
    integrity: { 'plugin.js': await sha256(source) },
  });
  const name = `${manifest.id}.infplugin.json`;
  const output = resolve(outDir, name);
  await mkdir(outDir, { recursive: true });
  await writeFile(output, JSON.stringify(pkg, null, 2) + '\n');
  return { name, output, manifest };
}
