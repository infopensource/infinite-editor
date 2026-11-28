#!/usr/bin/env node
import { buildPlugin } from '../build.js';

const args = process.argv.slice(2);
if (args.length === 1 && ['--help', '-h'].includes(args[0])) {
  console.log('Usage: infinite-plugin-build [--out-dir <directory>]');
} else if (args.length && (args.length !== 2 || args[0] !== '--out-dir' || !args[1])) {
  console.error('Usage: infinite-plugin-build [--out-dir <directory>]');
  process.exitCode = 1;
} else {
  try {
    const { manifest, output } = await buildPlugin({ outDir: args[1] });
    console.log(`${manifest.id} ${manifest.version} → ${output}`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
