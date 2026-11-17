import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

export async function testTableEditor({ send, evaluate, until, output }) {
  const rich = '.infinite-pm-host > .ProseMirror[contenteditable="true"]';
  const table = `${rich} table`;
  const checks = [], pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  const key = async (key, code, modifiers = 0, windowsVirtualKeyCode) => {
    for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key, code: code || key, modifiers, windowsVirtualKeyCode });
  };
  const point = async selector => evaluate(`(() => { const e=document.querySelector(${JSON.stringify(selector)}); if(!e)throw Error('Missing '+${JSON.stringify(selector)});e.scrollIntoView({block:'nearest',behavior:'instant'});const r=e.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2};})()`);
  const click = async (selector, modifiers = 0, button = 'left') => {
    const location = await point(selector);
    for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, ...location, button, modifiers, clickCount: 1 });
    await pause(50);
  };
  const cell = (r, c) => `${table} tbody > tr:nth-child(${r + 1}) > :nth-child(${c + 1})`;
  const toSource = async () => {
    await evaluate(`[...document.querySelectorAll('.status-right button')].find(b=>b.textContent.startsWith('Markdown')).click()`);
    await until(`!!document.querySelector('.cm-editor') && !document.querySelector('[data-slot="dialog-content"]')`, 'Source mode not ready');
  };
  const toRich = async () => {
    await evaluate(`[...document.querySelectorAll('.status-right button')].find(b=>b.textContent==='所见即所得').click()`);
    await until(`!!document.querySelector(${JSON.stringify(table)}) && !document.querySelector('[data-slot="dialog-content"]')`, 'Rich table not ready');
  };
  const context = async (r, c, name) => { await click(cell(r, c), 0, 'right'); await until(`!!document.querySelector('.infinite-table-menu:not([hidden])')`, 'Table menu not shown'); await click(`.infinite-table-menu [data-table-command="${name}"]`); };
  const fixture = '表格之前的正文\n\n| 章节 | 核心问题 | 进度 |\n| --- | --- | --- |\n| **引言** | 研究背景 | 已完成 |\n| 理论 | 理论比较 | 撰写中 |\n| 讨论 | 分析局限 | 待开始 |\n\n表格之后的正文';
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  await toSource(); await click('.cm-content'); await key('a', 'KeyA', 2, 65); await send('Input.insertText', { text: fixture });
  await until(`window.InfiniteMarkdownEditor.getValue().includes('分析局限')`, 'Source fixture not committed'); await toRich();
  await click(`${rich} > p:first-child`);
  await until(`!document.querySelector('.infinite-table-tools:not([hidden])')`, 'Idle table chrome is visible');
  const idle = await evaluate(`(()=>{const r=document.querySelector(${JSON.stringify(table)}).getBoundingClientRect();return {w:r.width,h:r.height};})()`);
  await click(cell(1, 0));
  await until(`!!document.querySelector('.infinite-table-tools:not([hidden]) [data-table-select]')`, 'Editing table chrome not visible');
  const editing = await evaluate(`(()=>{const r=document.querySelector(${JSON.stringify(table)}).getBoundingClientRect();return {w:r.width,h:r.height};})()`);
  assert.deepEqual(editing, idle);
  assert.equal(await evaluate(`document.querySelectorAll('[data-grip],.cell-grip').length`), 0);
  await click(`${rich} > p:last-child`); await until(`!document.querySelector('.infinite-table-tools:not([hidden])')`, 'Chrome did not hide after leaving table');
  checks.push('production editor: idle chrome hidden; active chrome shown; body size unchanged; no cell grips');

  await click(cell(1, 0)); await click(cell(2, 1), 8);
  assert.equal(await evaluate(`document.querySelectorAll(${JSON.stringify(rich + ' .infinite-table-selected-cell')}).length`), 4);
  await click(cell(3, 2), 2); assert.equal(await evaluate(`document.querySelectorAll(${JSON.stringify(rich + ' .infinite-table-selected-cell')}).length`), 5);
  await click(cell(3, 2), 2); assert.equal(await evaluate(`document.querySelectorAll(${JSON.stringify(rich + ' .infinite-table-selected-cell')}).length`), 4);
  await context(1, 0, 'merge');
  await until(`document.querySelector(${JSON.stringify(cell(1, 0))})?.rowSpan===2`, 'Merge did not update real document');
  assert.equal(await evaluate(`document.querySelector(${JSON.stringify(cell(1, 0))}).colSpan`), 2);
  assert.ok(await evaluate(`document.querySelector(${JSON.stringify(cell(1, 0))}).querySelector('strong')?.textContent==='引言'`));
  await until(`window.InfiniteMarkdownEditor.getValue().includes('infinite-editor:cell=2;2')`, 'Merge was not committed to Markdown');
  const merged = await evaluate(`window.InfiniteMarkdownEditor.getValue()`);
  await toSource(); assert.equal(await evaluate(`document.querySelectorAll('.infinite-table-tools').length`), 0);
  assert.ok(await evaluate(`document.querySelector('#markdown-math-preview td[rowspan="2"][colspan="2"]')`));
  await toRich(); await until(`document.querySelector(${JSON.stringify(cell(1, 0))})?.rowSpan===2`, 'Rust AST round trip lost merged cells');
  assert.equal(await evaluate(`window.InfiniteMarkdownEditor.getValue()`), merged);
  checks.push('Shift/Ctrl real cell selection; merge retains bold; Markdown and Rust mode round trip preserve spans');

  await context(1, 0, 'split');
  await click(cell(1, 0)); await click(cell(3, 2), 2);
  await evaluate(`[...document.querySelectorAll('.tabs-row button')].find(b=>b.textContent==='开始').click()`);
  await click('[data-paragraph-alignment="center"]');
  await until(`getComputedStyle(document.querySelector(${JSON.stringify(cell(1, 0))})).textAlign==='center'`, 'Cell alignment failed');
  assert.equal(await evaluate(`getComputedStyle(document.querySelector(${JSON.stringify(cell(3, 2))})).textAlign`), 'center');
  assert.notEqual(await evaluate(`getComputedStyle(document.querySelector(${JSON.stringify(cell(2, 2))})).textAlign`), 'center');
  await click(cell(1, 0));
  await until(`!!document.querySelector('.infinite-table-tools:not([hidden]) [data-resize="0"]')`, 'Resize handle missing');
  const before = await evaluate(`[...document.querySelector(${JSON.stringify(table)}).querySelectorAll('col')].map(e=>parseFloat(e.style.width))`);
  const resize = await point('.infinite-table-tools [data-resize="0"]');
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...resize, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: resize.x + 35, y: resize.y, button: 'left', buttons: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: resize.x + 35, y: resize.y, button: 'left', clickCount: 1 });
  await until(`parseFloat(document.querySelector(${JSON.stringify(table + ' col')}).style.width)>${before[0] + 1}`, 'Column resize did not commit');
  const after = await evaluate(`[...document.querySelector(${JSON.stringify(table)}).querySelectorAll('col')].map(e=>parseFloat(e.style.width))`);
  assert.ok(Math.abs(after.reduce((a, b) => a + b, 0) - 100) < .01);
  await context(1, 0, 'header');
  await until(`document.querySelector(${JSON.stringify(table)}).querySelectorAll('th').length===0`, 'Header toggle failed');
  await toSource(); assert.equal(await evaluate(`document.querySelectorAll('#markdown-math-preview th').length`), 0); await toRich();
  checks.push('noncontiguous selection alignment; real column dragging; optional header; source preview retains layout');

  await click(cell(1, 0)); await until(`!!document.querySelector('.infinite-table-tools:not([hidden]) [data-table-select]')`, 'Whole-table handle missing');
  await click('.infinite-table-tools [data-table-select]');
  assert.equal(await evaluate(`document.querySelectorAll(${JSON.stringify(rich + ' .infinite-table-selected-cell')}).length`), 12);
  const handle = await point('.infinite-table-tools [data-table-select]');
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...handle, button: 'left', clickCount: 1 }); await pause(450);
  await until(`!!document.querySelector('.infinite-table-moving-ghost')`, 'Long press did not enter move mode');
  const destination = await point(`${rich} > p:last-child`); destination.y += 23;
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...destination, button: 'left', buttons: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...destination, button: 'left', clickCount: 1 });
  await until(`document.querySelector(${JSON.stringify(rich)}).lastElementChild?.tagName==='TABLE'`, 'Long press did not move table');
  await key('z', 'KeyZ', 2, 90);
  await until(`document.querySelector(${JSON.stringify(rich)}).lastElementChild?.tagName==='P'`, 'Shared undo did not restore table position');
  checks.push('whole-table click selection; real long-press movement; unified document undo');

  await click(cell(1, 0));
  await until(`!!document.querySelector('.infinite-table-tools:not([hidden]) [data-table-add-row="4"]')`, 'Row insertion handle missing');
  await click('.infinite-table-tools [data-table-add-row="4"]');
  await until(`document.querySelector(${JSON.stringify(table)}).rows.length===5`, 'Row insertion failed');
  await key('z', 'KeyZ', 2, 90); await until(`document.querySelector(${JSON.stringify(table)}).rows.length===4`, 'Row insertion undo failed');
  await evaluate(`[...document.querySelectorAll('.tabs-row button')].find(b=>b.textContent==='插入').click()`);
  await click('[data-table-picker]'); await until(`!!document.querySelector('.infinite-table-picker')`, 'Production table picker missing');
  await key('ArrowRight', 'ArrowRight', 0, 39); await key('Enter', 'Enter', 0, 13);
  await until(`document.querySelectorAll(${JSON.stringify(table)}).length===2`, 'Grid picker did not insert in real editor');
  await key('z', 'KeyZ', 2, 90); await until(`document.querySelectorAll(${JSON.stringify(table)}).length===1`, 'Table insertion undo failed');
  await click(`${rich} > p:last-child`); await until(`!document.querySelector('.infinite-table-tools:not([hidden])')`, 'Idle chrome visible after actions');
  checks.push('real row insertion and undo; grid insertion via Dioxus ribbon; chrome hidden when editing ends');
  const screenshot = await send('Page.captureScreenshot', { format: 'png' }); writeFileSync(join(output, 'table-editor-idle.png'), Buffer.from(screenshot.data, 'base64'));
  await click(cell(1, 0)); await until(`!!document.querySelector('.infinite-table-tools:not([hidden]) [data-table-select]')`, 'Active chrome not restored');
  const active = await send('Page.captureScreenshot', { format: 'png' }); writeFileSync(join(output, 'table-editor-active.png'), Buffer.from(active.data, 'base64'));
  return { ok: true, checks, output };
}
