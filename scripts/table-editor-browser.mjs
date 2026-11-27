import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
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
  const ribbon = action => `[data-table-ribbon-command="table_edit:${action}"]`;
  const switchTab = label => evaluate(`[...document.querySelectorAll('.tabs-row button')].find(button=>button.textContent.trim()===${JSON.stringify(label)}).click()`);
  const setTableField = (field, value) => evaluate(`(() => {
    const input = document.querySelector('[data-table-ribbon-field="${field}"]');
    if (input.disabled) throw Error('Table field disabled: ${field}');
    input.value = ${JSON.stringify(value)};
    input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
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
  await switchTab('表格');
  await until(`document.querySelector(${JSON.stringify(ribbon('row-after'))})?.disabled`, 'Table editing controls should be disabled outside a table');
  assert.equal(await evaluate(`document.querySelector('[data-table-picker]').disabled`), false);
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
  await until(`!document.querySelector(${JSON.stringify(ribbon('merge'))}).disabled`, 'Merge should be enabled for a rectangular selection');
  assert.equal(await evaluate(`document.querySelectorAll(${JSON.stringify(rich + ' .infinite-table-selected-cell')}).length`), 4);
  assert.equal(await evaluate(`(() => {
    const editor = document.querySelector(${JSON.stringify(rich)});
    const native = document.getSelection();
    return native.isCollapsed && editor.contains(native.anchorNode)
      && editor.classList.contains('infinite-table-cell-selection')
      && getComputedStyle(editor).caretColor === 'rgba(0, 0, 0, 0)'
      && !document.querySelector('.infinite-selection-layer > div');
  })()`), true, 'Selecting cells must not create a native text range across the table');
  await click(cell(3, 2), 2); assert.equal(await evaluate(`document.querySelectorAll(${JSON.stringify(rich + ' .infinite-table-selected-cell')}).length`), 5);
  assert.equal(await evaluate('document.getSelection().isCollapsed'), true);
  assert.ok(await evaluate(`document.querySelector(${JSON.stringify(ribbon('merge'))}).disabled`));
  await click(cell(3, 2), 2); assert.equal(await evaluate(`document.querySelectorAll(${JSON.stringify(rich + ' .infinite-table-selected-cell')}).length`), 4);
  await click(ribbon('merge'));
  await until(`document.querySelector(${JSON.stringify(cell(1, 0))})?.rowSpan===2`, 'Merge did not update real document');
  assert.equal(await evaluate(`document.querySelector(${JSON.stringify(cell(1, 0))}).colSpan`), 2);
  assert.ok(await evaluate(`document.querySelector(${JSON.stringify(cell(1, 0))}).querySelector('strong')?.textContent==='引言'`));
  await until(`/^\\+-/m.test(window.InfiniteMarkdownEditor.getValue())`, 'Merge was not committed as grid Markdown');
  const merged = await evaluate(`window.InfiniteMarkdownEditor.getValue()`);
  await toSource(); assert.equal(await evaluate(`document.querySelectorAll('.infinite-table-tools').length`), 0);
  assert.ok(await evaluate(`document.querySelector(${JSON.stringify(ribbon('split'))}).disabled`));
  await until(`!!document.querySelector('#markdown-math-preview td[rowspan="2"][colspan="2"]')`, 'Source preview did not render the merged cell');
  await toRich(); await until(`document.querySelector(${JSON.stringify(cell(1, 0))})?.rowSpan===2`, 'Rust AST round trip lost merged cells');
  assert.equal(await evaluate(`window.InfiniteMarkdownEditor.getValue()`), merged);
  checks.push('Shift/Ctrl real cell selection; merge retains bold; Markdown and Rust mode round trip preserve spans');

  await click(cell(1, 0));
  await until(`!document.querySelector(${JSON.stringify(ribbon('split'))}).disabled`, 'Split should be enabled for a merged cell');
  await click(ribbon('split'));
  await click(cell(1, 2));
  await evaluate(`(() => {
    const text = document.querySelector(${JSON.stringify(cell(1, 2) + ' p')}).firstChild;
    document.getSelection().setBaseAndExtent(text, 0, text, 2);
  })()`);
  await until(`(() => {
    const editor = document.querySelector(${JSON.stringify(rich)});
    return !editor.classList.contains('infinite-table-cell-selection')
      && !!document.querySelector('.infinite-selection-layer > div')
      && document.getSelection().toString() === '已完';
  })()`, 'Ordinary text selection in a cell must stay visible');

  const start = await evaluate(`(() => {
    const text = document.querySelector(${JSON.stringify(cell(1, 2) + ' p')}).firstChild;
    const range = document.createRange();
    range.setStart(text, 2);
    range.collapse(true);
    const rect = range.getBoundingClientRect();
    return { x: rect.left, y: (rect.top + rect.bottom) / 2 };
  })()`);
  const end = await point(cell(1, 0));
  // Start with a plain caret so the browser extends text instead of dragging
  // the already highlighted text into the neighboring cell.
  await click(cell(1, 2));
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...start, button: 'left', buttons: 1, clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...end, button: 'left', buttons: 1 });
  const textStaysInCell = `(() => {
    const selection = document.getSelection();
    const paragraph = document.querySelector(${JSON.stringify(cell(1, 2) + ' p')});
    return !selection.isCollapsed && paragraph.contains(selection.anchorNode)
      && paragraph.contains(selection.focusNode) && selection.toString() === '已完';
  })()`;
  await until(textStaysInCell, 'Native text drag crossed into another cell while held');
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...end, button: 'left', clickCount: 1 });
  assert.equal(await evaluate(textStaysInCell), true);
  await evaluate(`(() => {
    const text = document.querySelector(${JSON.stringify(cell(1, 2) + ' p')}).firstChild;
    document.getSelection().collapse(text, 0);
  })()`);
  await key('ArrowLeft', 'ArrowLeft', 8, 37);
  await pause(50);
  assert.equal(await evaluate(`(() => {
    const native = document.getSelection();
    return native.isCollapsed && document.querySelector(${JSON.stringify(cell(1, 2))}).contains(native.anchorNode);
  })()`), true, 'Shift+ArrowLeft must stop at the first character of the cell');
  await evaluate(`(() => {
    const before = document.querySelector(${JSON.stringify(rich + ' > p:first-child')}).firstChild;
    const after = document.querySelector(${JSON.stringify(rich + ' > p:last-child')}).firstChild;
    document.getSelection().setBaseAndExtent(before, 1, after, 2);
  })()`);
  await until(`(() => {
    const native = document.getSelection();
    return !native.isCollapsed && native.containsNode(document.querySelector(${JSON.stringify(table)}), true);
  })()`, 'A document text selection starting outside the table should still cover it');
  checks.push('mouse and keyboard text selection stop at the cell edge; cell multi-selection and document ranges stay distinct');
  await click(cell(1, 0)); await click(cell(3, 2), 2);
  await click(ribbon('align:center'));
  await until(`getComputedStyle(document.querySelector(${JSON.stringify(cell(1, 0))})).textAlign==='center'`, 'Cell alignment failed');
  assert.equal(await evaluate(`getComputedStyle(document.querySelector(${JSON.stringify(cell(3, 2))})).textAlign`), 'center');
  assert.notEqual(await evaluate(`getComputedStyle(document.querySelector(${JSON.stringify(cell(2, 2))})).textAlign`), 'center');
  assert.equal(await evaluate(`document.querySelector(${JSON.stringify(ribbon('align:center'))}).getAttribute('aria-pressed')`), 'true');
  await setTableField('valign', 'middle');
  await until(`document.querySelector(${JSON.stringify(cell(1, 0))}).style.verticalAlign==='middle'`, 'Vertical alignment did not apply');
  await setTableField('borders', 'outer');
  await until(`document.querySelector(${JSON.stringify(table)}).classList.contains('infinite-table-borders-outer')`, 'Border control did not apply');
  assert.equal(await evaluate(`getComputedStyle(document.querySelector(${JSON.stringify(table)})).outlineStyle`), 'solid');
  await setTableField('fill', '#ccbbee');
  await until(`document.querySelector(${JSON.stringify(cell(1, 0))}).style.backgroundColor==='rgb(204, 187, 238)'`, 'Fill control did not apply');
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
  await toSource();
  await until(`!!document.querySelector('#markdown-math-preview td') && !document.querySelector('#markdown-math-preview th')`, 'Source preview did not remove the header');
  await toRich();
  checks.push('noncontiguous selection alignment; real column dragging; optional header; source preview retains layout');
  checks.push('Table ribbon tracks selection and mode; merge, split, alignment, borders and fill execute from controls');

  await click(cell(1, 0), 0, 'right');
  const menu = '.infinite-table-menu:not([hidden])';
  await until(`document.querySelectorAll('${menu} [role="group"]').length === 3`, 'Context menu groups are missing');
  const menuImage = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(output, 'table-menu.png'), Buffer.from(menuImage.data, 'base64'));
  await key('ArrowDown', 'ArrowDown', 0, 40);
  assert.equal(await evaluate('document.activeElement.dataset.tableCommand'), 'row-after');
  await key('Escape', 'Escape', 0, 27);
  await until(`!document.querySelector('${menu}')`, 'Context menu did not close on Escape');

  const previousDimensions = await evaluate('window.InfiniteMarkdownEditor.getValue()');
  await click(cell(1, 0), 0, 'right');
  await click(menu + ' [data-table-command="layout"]');
  const dialog = '.infinite-table-layout-dialog[open]';
  await until(`!!document.querySelector('${dialog}')`, 'Table dimensions dialog did not open');
  assert.equal(await evaluate(`document.activeElement.dataset.tableLayoutField`), 'rowHeightMm');
  await evaluate(`document.querySelector('[data-table-layout-field="rowHeightMm"]').value = '19'`);
  await click(dialog + ' [value="cancel"]');
  await until(`!document.querySelector('${dialog}')`, 'Cancel did not close the dimensions dialog');
  assert.equal(await evaluate('window.InfiniteMarkdownEditor.getValue()'), previousDimensions);
  await click(ribbon('layout'));
  await until(`!!document.querySelector('${dialog}')`, 'Table dimensions dialog did not reopen');
  const layoutImage = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(output, 'table-dimensions.png'), Buffer.from(layoutImage.data, 'base64'));
  await evaluate(`(() => {
    const fields = { rowHeightMm: '13', columnWidthMm: '42', borderWidthPt: '1.25' };
    for (const [name, value] of Object.entries(fields)) {
      const field = document.querySelector('[data-table-layout-field="' + name + '"]');
      field.value = value;
      field.dispatchEvent(new Event('input', { bubbles: true }));
    }
  })()`);
  await click(dialog + ' [value="apply"]');
  await until(`(() => {
    const grid = document.querySelector(${JSON.stringify(table)});
    return grid?.rows[1]?.style.height === '13mm' && grid.querySelector('col')?.style.width === '42mm'
      && grid.style.getPropertyValue('--infinite-table-border-width') === '1.25pt';
  })()`, 'Table dimensions did not apply to the correct row, column and table');
  assert.match(await evaluate('window.InfiniteMarkdownEditor.getValue()'), /"widthsMm":\[42,/);
  await key('z', 'KeyZ', 2, 90);
  await until(`window.InfiniteMarkdownEditor.getValue() === ${JSON.stringify(previousDimensions)}`, 'One undo did not restore all three dimensions');
  checks.push('grouped keyboard-accessible context menu and a single undoable dimensions dialog');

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
  await click(cell(1, 0));
  await click(ribbon('row-after'));
  await until(`document.querySelector(${JSON.stringify(table)}).rows.length===5`, 'Table ribbon insertion failed');
  await click(ribbon('delete-menu'));
  await until(`document.querySelector(${JSON.stringify(ribbon('delete-menu'))}).getAttribute('aria-expanded') === 'true'`, 'Delete menu did not open');
  await click('.infinite-table-menu[data-kind="delete"] [data-table-command="delete-rows"]');
  await until(`document.querySelector(${JSON.stringify(table)}).rows.length===4`, 'Table ribbon did not delete the inserted row');
  await click('[data-table-picker]');
  await until(`!!document.querySelector('.infinite-table-picker')`, 'Table tab did not open the grid');
  await key('Escape', 'Escape', 0, 27);
  await evaluate(`[...document.querySelectorAll('.tabs-row button')].find(b=>b.textContent==='插入').click()`);
  await click('[data-table-picker]'); await until(`!!document.querySelector('.infinite-table-picker')`, 'Production table picker missing');
  await key('ArrowRight', 'ArrowRight', 0, 39); await key('Enter', 'Enter', 0, 13);
  await until(`document.querySelectorAll(${JSON.stringify(table)}).length===2`, 'Grid picker did not insert in real editor');
  await key('z', 'KeyZ', 2, 90); await until(`document.querySelectorAll(${JSON.stringify(table)}).length===1`, 'Table insertion undo failed');
  await click(`${rich} > p:last-child`); await until(`!document.querySelector('.infinite-table-tools:not([hidden])')`, 'Idle chrome visible after actions');
  checks.push('row insertion and deletion through the Table tab; both insertion entry points; chrome hidden when editing ends');
  const screenshot = await send('Page.captureScreenshot', { format: 'png' }); writeFileSync(join(output, 'table-editor-idle.png'), Buffer.from(screenshot.data, 'base64'));
  await click(cell(1, 0)); await until(`!!document.querySelector('.infinite-table-tools:not([hidden]) [data-table-select]')`, 'Active chrome not restored');
  await switchTab('表格');
  await until(`!document.querySelector(${JSON.stringify(ribbon('row-after'))}).disabled`, 'Table ribbon did not react when reopened');
  const active = await send('Page.captureScreenshot', { format: 'png' }); writeFileSync(join(output, 'table-editor-active.png'), Buffer.from(active.data, 'base64'));
  await click(cell(1, 0) + ' > p:last-child');
  await key('End', 'End', 0, 35);
  await key('Enter', 'Enter', 0, 13);
  await send('Input.insertText', { text: '补充说明' });
  await key('Enter', 'Enter', 0, 13);
  await switchTab('开始');
  await click('button[title="无序列表"]');
  await send('Input.insertText', { text: '核对资料' });
  await until(`document.querySelector(${JSON.stringify(cell(1, 0) + ' > ul')})?.textContent.includes('核对资料')`, 'List could not be edited inside a table cell');
  await toSource();
  await until(`!!document.querySelector('#markdown-math-preview td > ul')`, 'Source preview lost the rich cell list');
  await toRich();
  assert.ok(await evaluate(`[...document.querySelectorAll(${JSON.stringify(cell(1, 0) + ' > p')})].some(p=>p.textContent==='补充说明')`));
  assert.ok(await evaluate(`document.querySelector(${JSON.stringify(cell(1, 0) + ' > ul')})?.textContent.includes('核对资料')`));
  checks.push('Enter creates editable cell paragraphs; ribbon list stays inside the cell through source and preview');
  const rowBreak = ribbon('page-break');
  const marker = 'data-table-page-break-before';
  const markedRow = `${table} tr[${marker}="true"]`;
  const pageGap = `${table} tr.infinite-pm-table-gap[data-pagination-kind="explicit"]`;
  await switchTab('表格');
  await click(cell(0, 0));
  await until(`document.querySelector(${JSON.stringify(rowBreak)}).disabled`, 'First row should not allow an internal break');
  await click(cell(2, 2));
  await click(rowBreak);
  await until(`document.querySelector(${JSON.stringify(pageGap)})?.nextElementSibling === document.querySelector(${JSON.stringify(markedRow)}) && !!document.querySelector(${JSON.stringify(markedRow)})`, 'Missing page break before the selected row');
  assert.equal(await evaluate(`document.querySelector(${JSON.stringify(rowBreak)}).getAttribute('aria-pressed')`), 'true');
  assert.match(await evaluate('window.InfiniteMarkdownEditor.getValue()'), /"pageBreaks":\[2\]/);
  await toSource();
  await until(`!!document.querySelector('#markdown-math-preview tr[${marker}]')`, 'Rust preview omitted the row break');
  await toRich();
  await until(`!!document.querySelector(${JSON.stringify(pageGap)})`, 'The requested break disappeared after reloading the rich projection');
  await click(markedRow + ' > td:last-child');
  await click(rowBreak);
  await until(`!document.querySelector(${JSON.stringify(pageGap)}) && !window.InfiniteMarkdownEditor.getValue().includes('"pageBreaks"')`, 'Removing the break did not restore automatic pagination');
  checks.push('manual row break from the Table tab; source round trip; toggle restores automatic pagination');
  const extraParagraph = '\n|                  |\n| Second paragraph |';
  const beforeSimplify = 'Keep *this spelling*.\n\n'
    + '+------------------+\n| **Introduction** |' + extraParagraph
    + '\n+------------------+\n| Example          |\n+------------------+\n\nKeep the ending.';
  await toSource();
  await click('.cm-content');
  await key('a', 'KeyA', 2, 65);
  await send('Input.insertText', { text: beforeSimplify });
  await until(`window.InfiniteMarkdownEditor.getValue() === ${JSON.stringify(beforeSimplify)}`, 'Grid table fixture pending');
  const from = beforeSimplify.indexOf(extraParagraph);
  assert.equal(await evaluate(`window.InfiniteMarkdownEditor.setSelection('markdown-editor-host', ${from}, ${from + extraParagraph.length}).ok`), true);
  await key('Backspace', 'Backspace', 0, 8);
  await until(`window.InfiniteMarkdownEditor.getValue().includes('| **Introduction**<!--')`, 'The grid remained after deleting its extra paragraph in source');
  const downgraded = await evaluate('window.InfiniteMarkdownEditor.getValue()');
  assert.ok(downgraded.startsWith('Keep *this spelling*.\n\n'));
  assert.ok(downgraded.endsWith('\n\nKeep the ending.'));
  await click('.cm-content');
  await key('z', 'KeyZ', 2, 90);
  await until(`window.InfiniteMarkdownEditor.getValue() === ${JSON.stringify(beforeSimplify)}`, 'Source history did not undo both the edit and the table rewrite');
  await key('y', 'KeyY', 2, 89);
  await until(`window.InfiniteMarkdownEditor.getValue() === ${JSON.stringify(downgraded)}`, 'Source history did not redo the grid table rewrite');
  await toRich();
  checks.push('source tables become Markdown immediately after removing the extra paragraph and share undo and redo with the edit');
  const noteFixtures = [
    // The two adjacent pipes are authored cell text, so a save must escape both.
    '| 标题 | 第二列 |\n| :---: | --- |\n| 正文[^1] \\[^1] | a\\|\\|b |\n\n[^1]: 尾注。',
    '<table data-table-note-syntax="explicit"><tr><td><p>正文<sup data-footnote-reference="1">[1]</sup> [^1]</p><p>第二段</p></td></tr></table>\n\n[^1]: 尾注。',
    '<table><tbody>'
    + '<tr><td><ol><li><p>Argument.[^1]</p></li></ol></td></tr>'
    + '<tr><td><p><strong>Reference List</strong></p></td></tr>'
    + '<tr><td><section data-footnote-definition="1"><span class="footnote-label">[1]</span>'
    + '<div data-footnote-content="true"><p>Book title.</p></div></section></td></tr></tbody></table>',
  ];
  const tableNotes = location => evaluate(`(() => {
    const table = document.querySelector(${JSON.stringify(location)});
    return {
      text: table.querySelector('td').textContent.trim(),
      notes: [...table.querySelectorAll('[data-footnote-reference]')].map(note => note.dataset.footnoteReference),
      definitions: [...table.querySelectorAll('[data-footnote-definition]')].map(note => note.dataset.footnoteDefinition),
    };
  })()`);
  for (const source of noteFixtures) {
    await toSource();
    await click('.cm-content');
    await key('a', 'KeyA', 2, 65);
    await send('Input.insertText', { text: source });
    await until(`window.InfiniteMarkdownEditor.getValue() === ${JSON.stringify(source)} && !!document.querySelector('#markdown-math-preview td [data-footnote-reference="1"]')`, 'Source preview lost the table note');
    const preview = await tableNotes('#markdown-math-preview table');
    await toRich();
    const edited = await tableNotes(table);
    assert.deepEqual(edited, preview);
    assert.deepEqual(edited.notes, ['1']);
    if (source.includes('Reference List')) {
      assert.deepEqual(edited.definitions, ['1']);
      assert.equal(edited.text, 'Argument.[1]');
    } else {
      assert.match(edited.text, /\[\^1\]/);
    }
    if (source.startsWith('|')) {
      await click(cell(1, 0));
      await click(rowBreak);
      await until(`window.InfiniteMarkdownEditor.getValue().includes('row-page-break=1')`, 'The pipe table did not retain the pagination marker');
      assert.match(await evaluate('window.InfiniteMarkdownEditor.getValue()'), /^\| /);
      await toSource();
      await until(`!!document.querySelector('#markdown-math-preview tr[${marker}]')`, 'Pipe table pagination was lost in preview');
      assert.deepEqual(await tableNotes('#markdown-math-preview table'), preview);
      await toRich();
    }
  }
  checks.push('Markdown and HTML table notes match between the source preview and the rich editor; pipe tables remain Markdown when paginated');
  const gridSource = readFileSync(new URL('../web/wysiwyg/fixtures/grid_table.md', import.meta.url), 'utf8');
  await toSource();
  await click('.cm-content');
  await key('a', 'KeyA', 2, 65);
  await send('Input.insertText', { text: gridSource });
  const gridDOM = selector => `(() => {
    const root = document.querySelector(${JSON.stringify(selector)});
    const grid = root?.querySelector('table');
    return !!(grid?.querySelector('td[rowspan="2"]') && grid.querySelector('td[colspan="2"]')
      && grid.querySelector('td [data-footnote-definition="inside"]') && root.querySelector('p [data-footnote-reference="inside"]')
      && grid.querySelector('td [data-footnote-reference="outside"]') && grid.querySelector('tr[data-table-page-break-before]')
      && [...grid.rows].some(row => row.style.height === '11mm') && grid.querySelector('col')?.style.width === '26mm'
      && grid.style.getPropertyValue('--infinite-table-border-width') === '0.75pt'
      && [...grid.querySelectorAll('td')].some(cell => cell.style.verticalAlign === 'middle'));
  })()`;
  await until(gridDOM('#markdown-math-preview'), 'Grid did not render styles, spans and cross-scope notes in source preview');
  await toRich();
  await until(gridDOM(rich), 'Grid did not preserve styles, spans and cross-scope notes in WYSIWYG');
  checks.push('Pandoc-style grid source preserves embedded notes and their references, spans, layout metadata and manual breaks');
  return { ok: true, checks, output };
}
