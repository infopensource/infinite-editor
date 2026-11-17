import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join, extname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const root = fileURLToPath(new URL('.', import.meta.url));
const output = mkdtempSync(join(tmpdir(), 'infinite-table-preview-'));
const server = createServer((request, response) => {
  const path = new URL(request.url, 'http://localhost').pathname;
  if (!['/', '/index.html', '/style.css', '/app.mjs', '/model.mjs', '/selection.mjs'].includes(path)) { response.writeHead(404).end(); return; }
  const file = join(root, path === '/' ? 'index.html' : path);
  response.writeHead(200, { 'Content-Type': { '.html': 'text/html', '.css': 'text/css', '.mjs': 'text/javascript' }[extname(file)] });
  response.end(readFileSync(file));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = spawn(process.env.CHROMIUM || 'chromium', ['--headless', '--no-sandbox', '--disable-gpu', '--no-first-run', '--remote-debugging-pipe', `--user-data-dir=${join(output, 'profile')}`], { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] });
let sequence = 0, buffer = '', stderr = '', sessionId;
const pending = new Map(), exceptions = [], checks = [];
function rejectAll(error) { for (const entry of pending.values()) { clearTimeout(entry.timer); entry.reject(error); } pending.clear(); }
browser.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-5000); });
browser.on('error', rejectAll);
browser.on('exit', () => rejectAll(new Error(stderr || 'Browser exited')));
browser.stdio[3].on('error', rejectAll);
browser.stdio[4].on('error', rejectAll);
browser.stdio[4].setEncoding('utf8');
browser.stdio[4].on('data', chunk => {
  buffer += chunk;
  let end;
  while ((end = buffer.indexOf('\0')) !== -1) {
    const message = JSON.parse(buffer.slice(0, end)); buffer = buffer.slice(end + 1);
    if (message.method === 'Runtime.exceptionThrown') exceptions.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
    const entry = pending.get(message.id); if (!entry) continue;
    pending.delete(message.id); clearTimeout(entry.timer);
    if (message.error) entry.reject(new Error(message.error.message)); else entry.resolve(message.result);
  }
});
function send(method, params = {}, session = sessionId) {
  return new Promise((resolve, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`Timed out: ${method}`)); }, 15000);
    pending.set(id, { resolve, reject, timer });
    browser.stdio[3].write(JSON.stringify({ id, method, params, ...(session ? { sessionId: session } : {}) }) + '\0');
  });
}
async function evaluate(expression) {
  const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? 'Evaluation failed');
  return result.result.value;
}
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(expression, message) {
  for (let i = 0; i < 80; i++) { if (await evaluate(expression)) return; await pause(40); }
  throw new Error(`${message}: ${exceptions.join('\n')}`);
}
async function point(selector, x = .5, y = .5) {
  return evaluate(`(() => { const element = document.querySelector(${JSON.stringify(selector)}); if (!element) throw new Error('Missing element: ' + ${JSON.stringify(selector)}); element.scrollIntoView({block:'nearest',behavior:'instant'}); const r = element.getBoundingClientRect(); return { x: r.left + r.width * ${x}, y: r.top + r.height * ${y} }; })()`);
}
async function mouse(type, position, extra = {}) { return send('Input.dispatchMouseEvent', { type, ...position, button: type === 'mouseMoved' ? 'none' : 'left', buttons: type === 'mousePressed' ? 1 : 0, ...extra }); }
async function click(selector, extra = {}) {
  const position = await point(selector);
  await mouse('mouseMoved', position); await mouse('mousePressed', position, { clickCount: 1, ...extra }); await mouse('mouseReleased', position, { clickCount: 1, ...extra });
}
async function key(key, code = key, modifiers = 0, keyCode) {
  for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key, code, modifiers, ...(keyCode ? { windowsVirtualKeyCode: keyCode } : {}) });
}
async function drag(from, to) {
  await mouse('mouseMoved', from); await mouse('mousePressed', from, { clickCount: 1 });
  for (let i = 1; i <= 8; i++) {
    await mouse('mouseMoved', { x: from.x + (to.x - from.x) * i / 8, y: from.y + (to.y - from.y) * i / 8 }, { buttons: 1 });
    await pause(20);
  }
  await mouse('mouseReleased', to, { clickCount: 1 });
}
const dimensions = () => evaluate(`({ rows: document.querySelector('.doc-table').rows.length, cols: document.querySelectorAll('.doc-table col').length })`);

try {
  const target = await send('Target.createTarget', { url: 'about:blank' }, null);
  ({ sessionId } = await send('Target.attachToTarget', { targetId: target.targetId, flatten: true }, null));
  await send('Runtime.enable'); await send('Page.enable');
  await send('Page.bringToFront');
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/` });
  await until(`document.querySelectorAll('.doc-table td').length === 20`, 'Initial table did not render');
  assert.deepEqual(await dimensions(), { rows: 6, cols: 4 });
  checks.push('initial rendering');

  await click('[data-r="1"][data-c="1"] .cell-content');
  await key('End'); await send('Input.insertText', { text: ' 浏览器输入测试' });
  await click('[data-tab="table"]');
  assert.ok(await evaluate(`document.querySelector('[data-r="1"][data-c="1"]').innerText.includes('浏览器输入测试')`));
  await click('[data-action="undo"]');
  assert.equal(await evaluate(`document.querySelector('[data-r="1"][data-c="1"]').innerText.includes('浏览器输入测试')`), false);
  await click('[data-action="redo"]');
  assert.ok(await evaluate(`document.querySelector('[data-r="1"][data-c="1"]').innerText.includes('浏览器输入测试')`));
  checks.push('real keyboard editing, grouped undo and redo');

  await click('[data-select-row="2"]');
  assert.equal(await evaluate(`document.querySelectorAll('.selected').length`), 4);
  await click('[data-action="row-after"]');
  assert.equal((await dimensions()).rows, 7);
  await click('[data-action="delete-rows"]');
  assert.equal((await dimensions()).rows, 6);
  checks.push('row selection, insertion and deletion preserve selection');

  await click('[data-select-col="1"]');
  assert.equal(await evaluate(`document.querySelectorAll('.selected').length`), 6);
  await click('[data-action="col-after"]');
  assert.equal((await dimensions()).cols, 5);
  await click('[data-action="delete-cols"]');
  assert.equal((await dimensions()).cols, 4);
  checks.push('column selection, insertion and deletion');

  await click('[data-select-row="1"]');
  await click('[data-select-row="2"]', { modifiers: 8 });
  assert.equal(await evaluate(`document.querySelectorAll('.selected').length`), 8);
  checks.push('Shift row selection');

  assert.equal(await evaluate(`document.querySelectorAll('.cell-grip, [data-grip]').length`), 0);
  await click('[data-r="1"][data-c="0"] .cell-content');
  await click('[data-r="3"][data-c="2"] .cell-content', { modifiers: 2 });
  assert.equal(await evaluate(`document.querySelectorAll('.selected').length`), 2);
  assert.ok(await evaluate(`document.querySelector('[data-action="merge"]').disabled`));
  await click('[data-tab="home"]');
  await click('#ribbon [data-action="align-center"]');
  assert.equal(await evaluate(`[...document.querySelectorAll('.doc-table td')].filter(el=>el.style.textAlign==='center').length`), 2);
  await click('[data-r="1"][data-c="0"] .cell-content', { modifiers: 2 });
  assert.equal(await evaluate(`document.querySelectorAll('.selected').length`), 1);
  await click('[data-r="3"][data-c="2"] .cell-content', { modifiers: 2 });
  assert.equal(await evaluate(`document.querySelectorAll('.selected').length`), 0);
  assert.ok(await evaluate(`document.querySelector('#ribbon [data-action="align-center"]').disabled`));
  await click('[data-action="undo"]');
  checks.push('Ctrl toggles disjoint cells, formatting affects only selected cells, merging gaps is disabled');

  await click('[data-tab="table"]');
  await click('[data-r="1"][data-c="0"] .cell-content');
  await click('[data-r="3"][data-c="0"] .cell-content', { modifiers: 2 });
  await click('[data-action="delete-rows"]');
  assert.equal((await dimensions()).rows, 4);
  assert.ok(await evaluate(`document.querySelector('.doc-table').innerText.includes('理论框架') && document.querySelector('.doc-table').innerText.includes('讨论')`));
  await click('[data-action="undo"]');
  await click('[data-r="1"][data-c="0"] .cell-content');
  await click('[data-r="1"][data-c="2"] .cell-content', { modifiers: 2 });
  await click('[data-action="delete-cols"]');
  assert.equal((await dimensions()).cols, 2);
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('.doc-table th')].map(el=>el.innerText)`), ['核心问题', '进度']);
  await click('[data-action="undo"]');
  checks.push('deleting disjoint selected rows and columns preserves the unselected gaps');

  await click('[data-r="0"][data-c="1"] .cell-content');
  await key('Home', 'Home', 0, 36);
  await key('ArrowRight', 'ArrowRight', 8, 39);
  assert.ok(await evaluate(`window.getSelection().toString().length > 0`));
  assert.equal(await evaluate(`document.querySelectorAll('.selected').length`), 0);
  checks.push('native keyboard text selection remains separate from cell selection');

  await click('[data-r="1"][data-c="0"] .cell-content');
  await click('[data-r="2"][data-c="1"] .cell-content', { modifiers: 8 });
  assert.equal(await evaluate(`document.querySelectorAll('.selected').length`), 4);
  const textBefore = await evaluate(`[...document.querySelectorAll('.selected .cell-content')].map(el=>el.innerText)`);
  await click('[data-action="merge"]');
  assert.equal(await evaluate(`document.querySelector('[data-r="1"][data-c="0"]').rowSpan`), 2);
  assert.equal(await evaluate(`document.querySelector('[data-r="1"][data-c="0"]').colSpan`), 2);
  assert.equal(await evaluate(`document.querySelector('[data-r="1"][data-c="0"] .cell-content').innerText`), textBefore.join('\n'));
  await click('[data-action="split"]');
  assert.equal(await evaluate(`document.querySelectorAll('.doc-table td, .doc-table th').length`), 24);
  await click('[data-action="undo"]'); await click('[data-action="undo"]');
  checks.push('Shift rectangle selection without cell grips, merge without losing text, split and undo');

  await click('.table-handle');
  assert.equal(await evaluate(`document.querySelectorAll('.selected').length`), 24);
  assert.equal(await evaluate(`document.querySelector('.table-shell').parentElement.dataset.placement`), 'plan');
  const handle = await point('.table-handle');
  await mouse('mouseMoved', handle); await mouse('mousePressed', handle, { clickCount: 1 });
  await pause(440);
  assert.ok(await evaluate(`document.body.classList.contains('table-moving')`));
  const destination = await point('#before-section-tables');
  await mouse('mouseMoved', destination, { buttons: 1 });
  await mouse('mouseReleased', destination, { clickCount: 1 });
  assert.equal(await evaluate(`document.querySelector('.table-shell').parentElement.dataset.placement`), 'intro');
  await click('[data-action="undo"]');
  assert.equal(await evaluate(`document.querySelector('.table-shell').parentElement.dataset.placement`), 'plan');
  const cancelHandle = await point('.table-handle');
  await mouse('mousePressed', cancelHandle, { clickCount: 1 }); await pause(440);
  await key('Escape'); await mouse('mouseReleased', cancelHandle, { clickCount: 1 });
  assert.equal(await evaluate(`document.body.classList.contains('table-moving')`), false);
  assert.equal(await evaluate(`document.querySelector('.table-shell').parentElement.dataset.placement`), 'plan');
  checks.push('table handle clicks select all; long press moves table between text sections; undo and Escape restore position');

  const widthsBefore = await evaluate(`[...document.querySelectorAll('.doc-table col')].map(el=>parseFloat(el.style.width))`);
  const resizeStart = await point('[data-resize="0"]', .5, .1);
  await drag(resizeStart, { x: resizeStart.x + 45, y: resizeStart.y });
  const widthsAfter = await evaluate(`[...document.querySelectorAll('.doc-table col')].map(el=>parseFloat(el.style.width))`);
  assert.ok(widthsAfter[0] > widthsBefore[0] + 3);
  assert.ok(Math.abs(widthsAfter.reduce((a, b) => a + b, 0) - 100) < .001);
  checks.push('real pointer column resize keeps total width');

  await click('#header-toggle');
  assert.equal(await evaluate(`document.querySelectorAll('.doc-table th').length`), 0);
  await click('#header-toggle');
  await click('#banded-toggle');
  assert.ok(await evaluate(`document.querySelector('.doc-table').classList.contains('banded')`));
  checks.push('optional header and banded styling');

  const selectedCell = await point('[data-r="1"][data-c="1"]');
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...selectedCell, button: 'right', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...selectedCell, button: 'right', clickCount: 1 });
  await until(`!document.querySelector('#context-menu').hidden`, 'Context menu did not open');
  await click('#context-menu [data-action="row-after"]');
  assert.equal((await dimensions()).rows, 7);
  await key('z', 'KeyZ', 2, 90);
  assert.equal((await dimensions()).rows, 6);
  checks.push('native context menu action and Ctrl+Z');

  await click('[data-tab="insert"]'); await click('[data-action="insert-picker"]');
  await until(`!document.querySelector('#popover').hidden`, 'Grid picker did not open');
  await key('ArrowRight'); await key('ArrowDown');
  assert.equal(await evaluate(`document.querySelector('#picker-size').textContent`), '4 列 × 4 行');
  await key('Enter');
  assert.equal(await evaluate(`document.querySelectorAll('.doc-table').length`), 2);
  assert.equal(await evaluate(`document.querySelectorAll('.doc-table')[1].rows.length`), 4);
  checks.push('keyboard grid insertion');

  await click('[data-tab="insert"]'); await click('[data-action="insert-dialog"]');
  assert.ok(await evaluate(`document.querySelector('#insert-dialog').open`));
  await evaluate(`document.querySelector('#insert-cols').value = '2'; document.querySelector('#insert-rows').value = '1'; document.querySelector('[name="header"]').checked = false`);
  await click('#insert-form [type="submit"]');
  assert.equal(await evaluate(`document.querySelectorAll('.doc-table').length`), 3);
  await click('.table-shell:last-child [data-r="0"][data-c="1"] .cell-content');
  assert.ok(await evaluate(`document.activeElement?.matches('.table-shell:last-child [data-r="0"][data-c="1"] .cell-content')`), 'Native click did not focus the last cell');
  await key('Tab');
  assert.equal(await evaluate(`document.querySelectorAll('.doc-table')[2].rows.length`), 2);
  checks.push('precise one-row insertion, Tab appends row');

  await click('.table-shell:last-child .table-handle');
  await key('Delete');
  assert.equal(await evaluate(`document.querySelectorAll('.doc-table').length`), 3);
  assert.equal(await evaluate(`[...document.querySelectorAll('.table-shell:last-child .cell-content')].every(el=>!el.innerText)`), true);
  checks.push('Delete clears selected content without removing structure');

  await pause(300);
  const saved = await evaluate(`localStorage.getItem('infinite-table-interaction-preview-v1')`);
  await send('Page.reload');
  await until(`document.querySelectorAll('.doc-table').length === 3`, 'Saved tables were not restored');
  assert.equal(await evaluate(`localStorage.getItem('infinite-table-interaction-preview-v1')`), saved);
  checks.push('reload restores local document');

  await click('#reset');
  assert.equal(await evaluate(`document.querySelectorAll('.doc-table').length`), 1);
  await click('[data-action="undo"]');
  assert.equal(await evaluate(`document.querySelectorAll('.doc-table').length`), 3);
  await click('#reset');
  await click('[data-tab="table"]');
  await click('[data-select-row="2"]');
  await evaluate(`document.querySelector('.canvas').scrollTo(0,0)`);
  const screenshot = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(output, 'desktop.png'), Buffer.from(screenshot.data, 'base64'));
  await send('Emulation.setDeviceMetricsOverride', { width: 900, height: 800, deviceScaleFactor: 1, mobile: false });
  await pause(100);
  assert.ok(await evaluate(`document.documentElement.scrollWidth <= innerWidth`));
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await pause(100);
  assert.ok(await evaluate(`document.documentElement.scrollWidth <= innerWidth`));
  checks.push('undoable reset and narrow viewport layout');
  assert.deepEqual(exceptions, []);
  writeFileSync(join(output, 'report.json'), JSON.stringify({ ok: true, checks, exceptions }, null, 2));
  console.log(JSON.stringify({ ok: true, checks, screenshot: join(output, 'desktop.png'), output }, null, 2));
} catch (error) {
  const screenshot = await send('Page.captureScreenshot', { format: 'png' }).catch(() => null);
  if (screenshot) writeFileSync(join(output, 'failure.png'), Buffer.from(screenshot.data, 'base64'));
  console.error(JSON.stringify({ checks, exceptions, output, active: await evaluate(`({element:document.activeElement?.outerHTML.slice(0,400),selection:document.querySelector('#selection-status')?.textContent})`).catch(() => null) }, null, 2));
  throw error;
} finally {
  await send('Browser.close', {}, null).catch(() => {});
  browser.kill(); server.close();
}
