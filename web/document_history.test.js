import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { hunks } from './history_dialog.js';
import { defaultPageFurniture } from './page_furniture.js';

const dom = new JSDOM('<main class="word-shell"></main><textarea id="bridge"></textarea>', { pretendToBeVisual: true });
for (const name of ['window', 'navigator', 'document', 'Node', 'HTMLElement', 'MutationObserver', 'Event', 'CustomEvent', 'requestAnimationFrame', 'cancelAnimationFrame']) globalThis[name] = dom.window[name];
dom.window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
dom.window.HTMLDialogElement.prototype.close = function () { this.onclose(); };
await import('./editor.js');
const api = window.InfiniteMarkdownEditor;
const shell = document.querySelector('main');
let revision = 0;
function open(markdown, saved, furniture = defaultPageFurniture(), drafts = []) {
  shell.dataset.documentTab = String(++revision);
  shell.dataset.documentRevision = String(revision);
  shell.dataset.documentHistory = JSON.stringify({ saved, drafts });
  shell.dataset.pageFurniture = JSON.stringify(furniture);
  api.initialize(markdown, revision, 'bridge');
}
const save = () => api.captureHistory(revision).data;
const edit = value => api.replaceAll(value, 'wysiwyg-command');
const click = label => [...document.querySelectorAll('dialog button')].find(b => b.textContent === label).click();

test('save midway through undo, reopen with grouped edits, metadata, selections and redo', () => {
  open('甲');
  api.setDocumentSelection(1);
  api.replaceAll('甲a');
  api.replaceAll('甲ab');
  const settings = api.getPageFurniture();
  settings.header.enabled = true;
  api.setPageFurniture(settings);
  edit('甲ab😀');
  api.undo();
  open('甲ab', save(), settings);
  assert.deepEqual(api.historyStatus(), { undo: true, redo: true });
  api.redo();
  assert.equal(api.getValue(), '甲ab😀');
  api.undo();
  api.undo();
  assert.equal(api.getPageFurniture().header.enabled, false);
  api.undo();
  assert.equal(api.getValue(), '甲');
  assert.equal(api.getSnapshot().selection.anchor, 1);
  assert.equal(api.undo(), false);
  open('甲', save());
  api.redo();
  api.redo();
  assert.equal(api.getValue(), '甲ab');
  assert.equal(api.getPageFurniture().header.enabled, true);
});

test('save separates adjacent typing, abandoned redo branch can be restored and undone', () => {
  open('A');
  api.replaceAll('AB');
  save();
  api.replaceAll('ABC');
  api.undo();
  assert.equal(api.getValue(), 'AB');
  edit('ABD');
  open('ABD', save());
  assert.equal(api.redo(), false);
  api.openHistory();
  document.querySelector('nav [data-id="3"]').click();
  click('恢复此版本');
  assert.equal(api.getValue(), 'ABC');
  api.undo();
  assert.equal(api.getValue(), 'ABD');
});

test('external edits detach the timeline and corrupt history cannot replace the file', () => {
  open('A');
  edit('B');
  open('external', save());
  assert.equal(api.undo(), false);
  api.openHistory();
  click('恢复此版本');
  assert.equal(api.getValue(), 'B');
  api.undo();
  assert.equal(api.getValue(), 'external');
  open('safe', '{bad');
  assert.equal(api.getValue(), 'safe');
  assert.equal(api.undo(), false);
});

test('recover only on request, clear both stacks', () => {
  open('start');
  edit('saved');
  const saved = save();
  edit('unsaved');
  open('saved', saved, defaultPageFurniture(), [save()]);
  assert.equal(api.getValue(), 'saved');
  api.openHistory();
  click('恢复此版本');
  assert.equal(api.getValue(), 'unsaved');
  api.undo();
  api.openHistory();
  click('清除历史');
  click('确认清除');
  assert.equal(api.getValue(), 'saved');
  assert.deepEqual(api.historyStatus(), { undo: false, redo: false });
});
test('restore individual line hunks, retaining unrelated edits and trailing newline', () => {
  const parts = hunks('x\ny\nz\n', 'A\ny\nB\n');
  assert.equal(parts[0].apply(), 'A\ny\nz\n');
  assert.equal(parts[1].apply(), 'x\ny\nB\n');
});

test('history compaction retains exactly the last thousand groups and a valid redo chain', () => {
  open('0');
  for (let i = 1; i <= 1020; i++) edit(String(i));
  const raw = save();
  assert.equal(JSON.parse(raw).nodes.length, 1001);
  open('1020', raw);
  for (let i = 0; i < 1000; i++) assert.equal(api.undo(), true);
  assert.equal(api.undo(), false);
  assert.equal(api.getValue(), '20');
  open('20', save());
  assert.equal(api.redo(), true);
  assert.equal(api.getValue(), '21');
});

test('drafts are isolated from exports and invalid drafts leave the saved undo chain intact', () => {
  open('A');
  edit('AB');
  const saved = save();
  edit('private draft');
  open('AB', saved, defaultPageFurniture(), [save(), 'malformed']);
  assert.ok(!save().includes('private draft'));
  assert.equal(api.undo(), true);
  assert.equal(api.getValue(), 'A');
});

test('named versions survive reopening and clearing history preserves page settings', () => {
  open('draft');
  const furniture = api.getPageFurniture();
  furniture.header.enabled = true;
  api.setPageFurniture(furniture);
  api.openHistory();
  document.querySelector('.version-tools input').value = '第一版';
  click('命名');
  click('关闭');
  open('draft', save(), furniture);
  api.openHistory();
  assert.ok(document.querySelector('dialog nav').textContent.includes('第一版'));
  click('清除历史');
  click('确认清除');
  assert.deepEqual(api.getPageFurniture(), furniture);
});
