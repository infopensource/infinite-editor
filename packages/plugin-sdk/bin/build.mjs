#!/usr/bin/env node
import { buildPlugin } from '../build.js';

const args = process.argv.slice(2);
if (args.length === 1 && ['--help', '-h'].includes(args[0])) {
  process.stdout.write('Usage: infinite-plugin-build [--out-dir <directory>]\n');
} else if (args.length && (args.length !== 2 || args[0] !== '--out-dir' || !args[1])) {
  process.stderr.write('Usage: infinite-plugin-build [--out-dir <directory>]\n');
  process.exitCode = 1;
} else {
  try {
    const { manifest, output } = await buildPlugin({ outDir: args[1] });
    process.stdout.write(`${manifest.id} ${manifest.version} → ${output}\n`);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}
