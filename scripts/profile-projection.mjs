// Run separately from builds/browser tests:
// node --expose-gc --max-old-space-size=512 scripts/profile-projection.mjs
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { EditorState } from 'prosemirror-state';
import { wysiwygSchema as schema } from '../web/wysiwyg/schema.js';
import { MarkdownProjection } from '../web/wysiwyg/markdown/projection.js';

if (!global.gc) throw new Error('Run with node --expose-gc to measure retained heap');

const blockCount = 200;
const edits = 120;
const text = '大文档正文 performance '.repeat(180);
let state = EditorState.create({
  doc: schema.nodes.doc.create(null, Array.from({ length: blockCount }, () => (
    schema.nodes.paragraph.create(null, schema.text(text))
  ))),
});
// Keep old immutable roots alive as rich undo snapshots do. Retaining roots
// must not also retain a complete serialized source and index for every edit.
const history = [state.doc];
const projection = new MarkdownProjection();
projection.snapshot(state.doc);
global.gc();
const heapBefore = process.memoryUsage().heapUsed;
const started = performance.now();
for (let index = 0; index < edits; index++) {
  state = state.apply(state.tr.insertText('x', 2));
  history.push(state.doc);
  projection.snapshot(state.doc).mapper.proseMirrorToSource(3);
}
global.gc();
const elapsedMs = performance.now() - started;
const retainedHeapMiB = (process.memoryUsage().heapUsed - heapBefore) / 1024 ** 2;
assert.equal(projection.stats.serializedBlocks, blockCount + edits);
assert.equal(projection.stats.parsedBlocks, edits);
console.log(JSON.stringify({
  node: process.version,
  snapshots: history.length,
  characters: projection.snapshot(state.doc).markdown.length,
  retainedHeapMiB,
  elapsedMs,
  stats: projection.stats,
}, null, 2));
