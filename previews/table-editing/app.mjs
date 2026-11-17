import { clone, sampleDocument, createTable, grid, normalizeRange, selectedCells, insertRows, insertColumns, deleteRows, deleteColumns, mergeCells, splitCells, resizeColumns, moveTable, validateDocument } from './model.mjs';
import { boundsOf, toggleCell, isRectangle, selectedAxis } from './selection.mjs';

const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];
const escape = value => String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const storageKey = 'infinite-table-interaction-preview-v1';
let doc = sampleDocument(), saveAvailable = true;
try { const saved = JSON.parse(localStorage.getItem(storageKey)); if (validateDocument(saved)) doc = saved; } catch { /* A blocked or empty store must not prevent editing. */ }
let activeId = doc.tables[0]?.id ?? null;
let selection = { r0: 1, r1: 1, c0: 0, c1: 0 }, selectionKind = 'caret', anchor = { r: 1, c: 0 };
let tab = 'home', editingBefore = null, saveTimer, toastTimer, drag = null, selectionDrag = null;
let explicitSelection = null, tableHold = null, tableDrag = null, suppressHandleClick = false;
const past = [], future = [];
const table = () => doc.tables.find(item => item.id === activeId);
const range = () => selection;
const chosen = () => table() ? (explicitSelection ? table().cells.filter(item => explicitSelection.has(item.id)) : selectedCells(table(), range())) : [];
const canMerge = () => table() && chosen().length > 1 && isRectangle(table(), chosen(), range());
const point = item => ({ r: item.r, c: item.c });
const labels = { left: '左对齐', center: '居中', right: '右对齐' };

function announce(message) {
  $('#toast').textContent = message; $('#toast').hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('#toast').hidden = true; }, 2300);
}

function save() {
  $('#save-status').textContent = '正在保存…';
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try { localStorage.setItem(storageKey, JSON.stringify(doc)); saveAvailable = true; }
    catch { saveAvailable = false; }
    $('#save-status').textContent = saveAvailable ? '已保存到此浏览器' : '存储不可用 · 修改仅保留在本页';
  }, 220);
}

function remember(before) {
  if (JSON.stringify(before) === JSON.stringify(doc)) return;
  past.push(before); if (past.length > 80) past.shift(); future.length = 0;
  save(); updateHistoryButtons();
}

function flushEdit() {
  if (editingBefore) { const before = editingBefore; editingBefore = null; remember(before); }
}

function transaction(change, message) {
  flushEdit();
  const before = clone(doc);
  change();
  if (!validateDocument(doc)) { doc = before; render(); throw new Error('Invalid table operation'); }
  remember(before); clampSelection(); render();
  if (message) announce(message);
}

function clampSelection() {
  if (!table()) activeId = doc.tables[0]?.id ?? null;
  if (table()) {
    if (explicitSelection) {
      explicitSelection = new Set(table().cells.filter(item => explicitSelection.has(item.id)).map(item => item.id));
      selection = boundsOf(table(), chosen());
    }
    selection = normalizeRange(table(), { r: selection.r0, c: selection.c0 }, { r: selection.r1, c: selection.c1 });
    anchor = { r: selection.r0, c: selection.c0 };
  }
}

function selectionLabel() {
  if (!table()) return '尚未选择表格';
  if (!chosen().length) return '未选择单元格';
  const { r0, r1, c0, c1 } = range();
  if (selectionKind === 'table') return '已选择整张表格';
  if (selectionKind === 'row') return r0 === r1 ? `已选择第 ${r0 + 1} 行` : `已选择第 ${r0 + 1}–${r1 + 1} 行`;
  if (selectionKind === 'column') return c0 === c1 ? `已选择第 ${c0 + 1} 列` : `已选择第 ${c0 + 1}–${c1 + 1} 列`;
  if (selectionKind === 'caret') return `第 ${r0 + 1} 行，第 ${c0 + 1} 列`;
  return `已选择 ${chosen().length} 个单元格${explicitSelection && !isRectangle(table(), chosen(), range()) ? '（不连续）' : ''}`;
}

function setSelection(id, a, b = a, kind = 'cells', retainAnchor = false) {
  flushEdit(); activeId = id; explicitSelection = null;
  selection = normalizeRange(table(), a, b); selectionKind = kind;
  if (!retainAnchor) anchor = a;
  paintSelection(); renderRibbon(); renderInspector(); updateStatus();
}

function toggleSelection(id, item) {
  flushEdit();
  const previous = activeId === id ? chosen().map(item => item.id) : [];
  activeId = id; explicitSelection = toggleCell(previous, item.id);
  selection = boundsOf(table(), chosen()); selectionKind = 'cells'; anchor = point(item);
  document.activeElement?.closest('.cell-content')?.blur(); window.getSelection().removeAllRanges();
  paintSelection(); renderRibbon(); renderInspector(); updateStatus();
}

function button(action, text, icon = '', large = false, disabled = false, pressed = false) {
  return `<button type="button" data-action="${action}" class="ribbon-button${large ? ' large' : ''}${pressed ? ' pressed' : ''}" ${disabled ? 'disabled' : ''} title="${escape(text)}">${icon ? `<span class="icon" aria-hidden="true">${icon}</span>` : ''}<span>${text}</span></button>`;
}
const group = (name, controls) => `<div class="ribbon-group"><div class="ribbon-controls">${controls}</div><div class="group-label">${name}</div></div>`;

function renderRibbon() {
  const off = !table() || !chosen().length;
  const selectionCells = chosen();
  const selectedRows = selectedAxis(selectionCells, 'r').length, selectedCols = selectedAxis(selectionCells, 'c').length;
  if (tab === 'home') {
    $('#ribbon').innerHTML = group('字符', button('bold', '加粗', 'B', false, off, selectionCells.length > 0 && selectionCells.every(item => item.bold)))
      + group('单元格对齐', ['left', 'center', 'right'].map((value, i) => button(`align-${value}`, labels[value], ['☰', '≡', '☷'][i], false, off, selectionCells.length > 0 && selectionCells.every(item => item.align === value))).join(''))
      + group('插入', button('insert-picker', '表格 ▾', '▦', true))
      + group('表格编辑', button('show-table', '表格工具', '▤', true, off))
      + group('', '<div class="ribbon-note">点进表格直接编辑，右键打开操作菜单。<br>需要调整结构时，切换到“表格”选项卡。</div>');
  } else if (tab === 'insert') {
    $('#ribbon').innerHTML = group('表格', button('insert-picker', '表格 ▾', '▦', true))
      + group('精确插入', button('insert-dialog', '指定行列数…', '⊞', true))
      + group('', '<div class="ribbon-note">用网格选择尺寸，点击即可插入。<br>大表格可以输入精确行列数，表头由你选择。</div>');
  } else {
    $('#ribbon').innerHTML = group('行与列', `<div class="ribbon-stack">${button('row-before', '上方插入', '↥', false, off)}${button('row-after', '下方插入', '↧', false, off)}${button('col-before', '左侧插入', '↤', false, off)}${button('col-after', '右侧插入', '↦', false, off)}</div>`)
      + group('合并与拆分', button('merge', '合并单元格', '⊞', true, !canMerge()) + button('split', '拆分单元格', '⊟', true, off || !selectionCells.some(item => item.rs > 1 || item.cs > 1)))
      + group('尺寸', button('distribute', '平均分布列', '↔', true, off))
      + group('删除', `<div class="ribbon-stack">${button('delete-rows', `删除 ${selectedRows} 行`, '−', false, off)}${button('delete-cols', `删除 ${selectedCols} 列`, '−', false, off)}${button('clear', '清空内容', '⌫', false, off)}${button('delete-table', '删除表格', '▧', false, off)}</div>`)
      + group('新建', button('insert-picker', '表格 ▾', '▦', true));
  }
  $$('.tab').forEach(item => { item.classList.toggle('active', item.dataset.tab === tab); item.setAttribute('aria-selected', String(item.dataset.tab === tab)); });
  $('.table-tab').hidden = off;
  updateHistoryButtons();
}

function renderInspector() {
  const current = table();
  if (!current) { $('#inspector-content').innerHTML = '<p class="inspector-empty">插入一张表格后，在这里调整表格和单元格属性。</p>'; return; }
  const items = chosen();
  const singleColumn = selectedAxis(items, 'c').length === 1;
  const fill = items[0]?.fill || '#ffffff';
  $('#inspector-content').innerHTML = `<div class="selection-card"><small>当前选区</small><strong>${selectionLabel()}</strong><p>${current.rows} 行 × ${current.cols} 列 · ${current.cells.length} 个单元格</p></div>
    <section class="property-section"><h3>表格</h3>
      <label class="check-label"><input id="header-toggle" type="checkbox" ${current.header ? 'checked' : ''}>首行为表头</label>
      <label class="check-label"><input id="banded-toggle" type="checkbox" ${current.banded ? 'checked' : ''}>隔行底色</label>
      <label class="property-row">边框<select id="border-style"><option value="all" ${current.borders === 'all' ? 'selected' : ''}>所有边框</option><option value="outer" ${current.borders === 'outer' ? 'selected' : ''}>仅外边框</option><option value="none" ${current.borders === 'none' ? 'selected' : ''}>无边框</option></select></label>
    </section>
    <section class="property-section"><h3>单元格</h3><div class="property-row"><span>水平对齐</span><div class="segmented">${['left', 'center', 'right'].map((value, i) => `<button data-action="align-${value}" title="${labels[value]}" aria-label="${labels[value]}" class="${items.length && items.every(item => item.align === value) ? 'pressed' : ''}">${['☰', '≡', '☷'][i]}</button>`).join('')}</div></div>
      <label class="property-row">垂直对齐<select id="vertical-align">${[['top', '顶部'], ['middle', '居中'], ['bottom', '底部']].map(([value, title]) => `<option value="${value}" ${items.every(item => item.valign === value) ? 'selected' : ''}>${title}</option>`).join('')}</select></label>
      <div class="property-row"><label for="cell-fill">单元格底色</label><input id="cell-fill" type="color" value="${escape(fill)}"><button data-action="no-fill" title="清除底色">清除</button></div>
    </section>
    <section class="property-section"><h3>列宽</h3><label class="property-row">正文宽度占比<input id="column-width" aria-label="当前列宽百分比" type="number" min="3" max="97" step="0.5" value="${singleColumn ? current.widths[range().c0].toFixed(1) : ''}" ${!singleColumn || current.cols === 1 ? 'disabled' : ''}></label><div class="property-row"><span>${singleColumn ? '相邻列同步调整，保持表格总宽' : '选择单列后可输入精确宽度'}</span></div>${button('distribute', '平均分布所有列', '↔')}</section>`;
}

function renderTables() {
  const markup = (current, index) => {
    const slots = grid(current);
    return `<section class="table-shell${current.id === activeId ? ' active' : ''}" data-table="${current.id}" aria-label="表格 ${index + 1}">
      <div class="table-frame"><button class="table-handle" title="点击选择整张表格；长按后拖动移动" aria-label="点击选择整张表格，长按后拖动移动" data-select-table="${current.id}">✥</button>
      <div class="column-handles">${current.widths.map((width, c) => `<button class="col-handle" style="width:${width}%" data-select-col="${c}" aria-label="选择第 ${c + 1} 列">${String.fromCharCode(65 + c)}</button>`).join('')}</div>
      <table class="doc-table ${current.banded ? 'banded' : ''} borders-${current.borders}" aria-label="可编辑表格 ${index + 1}"><colgroup>${current.widths.map(width => `<col style="width:${width}%">`).join('')}</colgroup><tbody>${slots.map((row, r) => `<tr>${row.map((item, c) => {
        if (item.r !== r || item.c !== c) return '';
        const tag = current.header && r === 0 ? 'th' : 'td';
        return `<${tag} data-cell="${item.id}" data-r="${r}" data-c="${c}" rowspan="${item.rs}" colspan="${item.cs}" style="text-align:${item.align};vertical-align:${item.valign};${item.fill ? `background-color:${escape(item.fill)};` : ''}${item.bold ? 'font-weight:700;' : ''}"><div class="cell-content" contenteditable="true" spellcheck="false" role="textbox" aria-multiline="true" aria-label="第 ${r + 1} 行，第 ${c + 1} 列">${escape(item.text)}</div></${tag}>`;
      }).join('')}</tr>`).join('')}</tbody></table>
      <div class="table-overlays"></div></div><div class="table-caption"><span>表格 ${index + 1} · ${current.rows} 行 ${current.cols} 列</span><button data-action="show-table" data-owner="${current.id}">表格工具 ↗</button></div></section>`;
  };
  for (const container of $$('.table-container')) {
    container.innerHTML = doc.tables.map((current, index) => (current.placement || 'plan') === container.dataset.placement ? markup(current, index) : '').join('');
  }
  layoutHandles(); paintSelection();
}

function layoutHandles() {
  for (const shell of $$('.table-shell')) {
    const current = doc.tables.find(item => item.id === shell.dataset.table), frame = shell.querySelector('.table-frame'), rect = frame.getBoundingClientRect();
    const rows = [...shell.querySelectorAll('tbody > tr')];
    let markup = '';
    rows.forEach((row, r) => {
      const rowRect = row.getBoundingClientRect(), top = rowRect.top - rect.top;
      markup += `<button class="row-handle" data-select-row="${r}" style="top:${top}px;height:${rowRect.height}px" aria-label="选择第 ${r + 1} 行">${r + 1}</button><button class="edge-add row-add" data-add-row="${r}" style="top:${top}px" title="在第 ${r + 1} 行上方插入一行" aria-label="在第 ${r + 1} 行上方插入一行">+</button>`;
    });
    markup += `<button class="edge-add row-add" data-add-row="${current.rows}" style="top:${rect.height}px" title="在末尾添加一行" aria-label="在末尾添加一行">+</button>`;
    let offset = 0;
    for (let c = 0; c <= current.cols; c++) {
      markup += `<button class="edge-add col-add" data-add-col="${c}" style="left:${offset}%" title="在此处插入一列" aria-label="在第 ${c + 1} 列位置插入一列">+</button>`;
      if (c > 0 && c < current.cols) markup += `<div role="separator" aria-label="调整第 ${c} 列宽度" aria-orientation="vertical" tabindex="0" class="resize-handle" data-resize="${c - 1}" style="left:${offset}%"></div>`;
      offset += current.widths[c] ?? 0;
    }
    shell.querySelector('.table-overlays').innerHTML = markup;
  }
}

function paintSelection() {
  for (const shell of $$('.table-shell')) {
    const active = shell.dataset.table === activeId;
    shell.classList.toggle('active', active);
    const ids = new Set(active ? chosen().map(item => item.id) : []);
    for (const element of shell.querySelectorAll('[data-cell]')) {
      const selected = ids.has(element.dataset.cell) && selectionKind !== 'caret';
      element.classList.toggle('selected', selected);
      element.setAttribute('aria-selected', String(selected));
    }
    for (const element of shell.querySelectorAll('[data-select-col]')) element.classList.toggle('chosen', active && ['column', 'table'].includes(selectionKind) && +element.dataset.selectCol >= range().c0 && +element.dataset.selectCol <= range().c1);
    for (const element of shell.querySelectorAll('[data-select-row]')) element.classList.toggle('chosen', active && ['row', 'table'].includes(selectionKind) && +element.dataset.selectRow >= range().r0 && +element.dataset.selectRow <= range().r1);
  }
}

function updateStatus() {
  $('#selection-status').textContent = selectionLabel();
  $('#dimensions-status').textContent = table() ? `当前表格 ${table().rows} 行 × ${table().cols} 列` : '';
}
function updateHistoryButtons() {
  $$('[data-action="undo"]').forEach(element => { element.disabled = !past.length && !editingBefore; });
  $$('[data-action="redo"]').forEach(element => { element.disabled = !future.length; });
}
function render() { renderTables(); renderRibbon(); renderInspector(); updateStatus(); }

function focusCell(r, c) {
  const current = table(); if (!current) return;
  const item = grid(current)[Math.min(r, current.rows - 1)][Math.min(c, current.cols - 1)];
  setSelection(current.id, point(item), point(item), 'caret');
  const element = $(`[data-cell="${item.id}"] .cell-content`); element?.focus();
  if (element) { const caret = document.createRange(); caret.selectNodeContents(element); caret.collapse(false); const native = window.getSelection(); native.removeAllRanges(); native.addRange(caret); }
}

function action(name, source) {
  closeMenus(); flushEdit();
  if (source?.dataset.owner) activeId = source.dataset.owner;
  if (name === 'insert-picker') { openPicker(source); return; }
  if (name === 'insert-dialog') { $('#insert-dialog').showModal(); $('#insert-cols').focus(); return; }
  if (name === 'show-table') { tab = 'table'; renderRibbon(); return; }
  if (name === 'undo' || name === 'redo') {
    const from = name === 'undo' ? past : future, to = name === 'undo' ? future : past;
    if (!from.length) return;
    to.push(clone(doc)); doc = from.pop(); explicitSelection = null; clampSelection(); save(); render(); announce(name === 'undo' ? '已撤销' : '已重做'); return;
  }
  const current = table(); if (!current || !chosen().length) return;
  const { r0, r1, c0, c1 } = range();
  if (['row-before', 'row-after'].includes(name)) {
    if (current.rows >= 100) { announce('预览最多支持 100 行'); return; }
    const at = name === 'row-before' ? r0 : r1 + 1;
    transaction(() => { insertRows(current, at); explicitSelection = null; selection = { r0: at, r1: at, c0: 0, c1: current.cols - 1 }; selectionKind = 'row'; }, '已插入 1 行');
  } else if (['col-before', 'col-after'].includes(name)) {
    if (current.cols >= 20) { announce('预览最多支持 20 列'); return; }
    const at = name === 'col-before' ? c0 : c1 + 1;
    transaction(() => { insertColumns(current, at); explicitSelection = null; selection = { r0: 0, r1: current.rows - 1, c0: at, c1: at }; selectionKind = 'column'; }, '已插入 1 列');
  } else if (name === 'delete-rows' || name === 'delete-cols') {
    const rowOperation = name === 'delete-rows';
    transaction(() => {
      const indices = selectedAxis(chosen(), rowOperation ? 'r' : 'c').reverse();
      for (const index of indices) {
        const remains = rowOperation ? deleteRows(current, index) : deleteColumns(current, index);
        if (!remains) { doc.tables = doc.tables.filter(item => item.id !== current.id); activeId = null; break; }
      }
      explicitSelection = null;
      selectionKind = 'cells';
    }, `已删除所选${rowOperation ? '行' : '列'}`);
  } else if (name === 'delete-table') {
    transaction(() => { doc.tables = doc.tables.filter(item => item.id !== current.id); activeId = null; }, '已删除表格 · 可按 Ctrl+Z 撤销');
  } else if (name === 'clear') {
    transaction(() => { chosen().forEach(item => { item.text = ''; }); }, '已清空内容，保留表格结构');
  } else if (name === 'merge') {
    if (!canMerge()) return;
    transaction(() => { mergeCells(current, range()); explicitSelection = null; selectionKind = 'cells'; }, '已合并单元格，原有文字已保留');
  } else if (name === 'split') {
    if (!chosen().some(item => item.rs > 1 || item.cs > 1)) return;
    transaction(() => { for (const item of [...chosen()]) splitCells(current, normalizeRange(current, point(item))); explicitSelection = null; selectionKind = 'cells'; }, '已拆分为单格，文字保留在左上格');
  } else if (name === 'distribute') {
    transaction(() => { current.widths = Array(current.cols).fill(100 / current.cols); }, '列宽已平均分布');
  } else if (name.startsWith('align-')) {
    transaction(() => { chosen().forEach(item => { item.align = name.slice(6); }); });
  } else if (name === 'bold') {
    const bold = !chosen().every(item => item.bold);
    transaction(() => { chosen().forEach(item => { item.bold = bold; }); });
  } else if (name === 'no-fill') {
    transaction(() => { chosen().forEach(item => { item.fill = ''; }); });
  }
}

function closeMenus() { $('#popover').hidden = true; $('#context-menu').hidden = true; }
function positionMenu(element, x, y) {
  element.hidden = false;
  const rect = element.getBoundingClientRect();
  element.style.left = `${Math.max(8, Math.min(x, innerWidth - rect.width - 8))}px`;
  element.style.top = `${Math.max(8, Math.min(y, innerHeight - rect.height - 35))}px`;
}

let pickerSize = { rows: 3, cols: 3 };
function highlightPicker(rows, cols) {
  pickerSize = { rows, cols };
  $('#picker-size').textContent = `${cols} 列 × ${rows} 行`;
  $$('.grid-square').forEach(element => { element.classList.toggle('highlight', +element.dataset.row <= rows && +element.dataset.col <= cols); });
}
function openPicker(source = $('#document-add')) {
  const popover = $('#popover');
  popover.innerHTML = `<div class="popover-title"><strong>插入表格</strong><span id="picker-size"></span></div><div class="grid-picker" role="group" aria-label="选择表格尺寸，方向键调整，回车插入">${Array.from({ length: 80 }, (_, index) => `<button class="grid-square" data-row="${Math.floor(index / 10) + 1}" data-col="${index % 10 + 1}" aria-label="插入 ${index % 10 + 1} 列 ${Math.floor(index / 10) + 1} 行表格" tabindex="${index === 22 ? '0' : '-1'}"></button>`).join('')}</div><label class="check-label"><input id="picker-header" type="checkbox">首行为表头</label><div class="popover-footer"><button data-action="insert-dialog">插入表格… <span style="float:right;color:#aaa">精确设置</span></button></div>`;
  highlightPicker(3, 3);
  const rect = source.getBoundingClientRect(); positionMenu(popover, rect.left, rect.bottom + 5);
  $('.grid-square[tabindex="0"]').focus({ preventScroll: true });
}

function addTable(rows, cols, header) {
  if (doc.tables.length >= 30) { announce('预览最多支持 30 张表格'); return; }
  transaction(() => {
    const created = createTable(rows, cols, header), index = doc.tables.findIndex(item => item.id === activeId);
    created.placement = table()?.placement || 'plan'; explicitSelection = null;
    doc.tables.splice(index < 0 ? doc.tables.length : index + 1, 0, created);
    activeId = created.id; selection = { r0: 0, r1: 0, c0: 0, c1: 0 }; selectionKind = 'caret';
  }, `已插入 ${cols} 列 ${rows} 行表格`);
  closeMenus(); focusCell(0, 0); $(`[data-table="${activeId}"]`).scrollIntoView({ block: 'nearest', behavior: 'instant' });
}

function openContextMenu(event, cellElement) {
  event.preventDefault(); flushEdit();
  const shell = cellElement.closest('[data-table]');
  const item = doc.tables.find(item => item.id === shell.dataset.table).cells.find(item => item.id === cellElement.dataset.cell);
  if (activeId !== shell.dataset.table || !chosen().some(selected => selected.id === item.id)) setSelection(shell.dataset.table, point(item), point(item), 'cells');
  const rows = selectedAxis(chosen(), 'r').length, cols = selectedAxis(chosen(), 'c').length;
  const entry = (name, text, disabled = false, danger = false, hint = '') => `<button role="menuitem" data-action="${name}" ${disabled ? 'disabled' : ''} class="${danger ? 'danger' : ''}">${text}${hint ? `<small>${hint}</small>` : ''}</button>`;
  $('#context-menu').innerHTML = entry('row-before', '在上方插入一行') + entry('row-after', '在下方插入一行') + entry('col-before', '在左侧插入一列') + entry('col-after', '在右侧插入一列') + '<div class="separator"></div>'
    + entry('merge', '合并所选单元格', !canMerge()) + entry('split', '拆分为单格', !chosen().some(item => item.rs > 1 || item.cs > 1)) + '<div class="separator"></div>'
    + entry('clear', '清空所选内容', false, false, 'Delete') + entry('delete-rows', `删除所选 ${rows} 行`, false, true) + entry('delete-cols', `删除所选 ${cols} 列`, false, true) + entry('delete-table', '删除整张表格', false, true);
  closeMenus(); positionMenu($('#context-menu'), event.clientX, event.clientY);
  $('#context-menu button:not(:disabled)').focus({ preventScroll: true });
}

function startTableHold(event, current, handle) {
  setSelection(current.id, { r: 0, c: 0 }, { r: current.rows - 1, c: current.cols - 1 }, 'table');
  document.activeElement?.closest('.cell-content')?.blur(); window.getSelection().removeAllRanges();
  handle.setPointerCapture(event.pointerId);
  tableHold = { id: current.id, x: event.clientX, y: event.clientY, pointerId: event.pointerId, timer: setTimeout(() => {
    tableDrag = { id: current.id, destination: null };
    suppressHandleClick = true; document.body.classList.add('table-moving');
    $(`[data-table="${current.id}"]`).classList.add('table-lifted');
    const ghost = document.createElement('div'); ghost.className = 'table-drag-ghost'; ghost.id = 'table-drag-ghost'; ghost.textContent = `▦  移动表格 · ${current.rows} 行 × ${current.cols} 列`;
    document.body.append(ghost);
    const marker = document.createElement('div'); marker.id = 'table-drop-marker'; marker.className = 'table-drop-marker'; marker.hidden = true; document.body.append(marker);
    updateTableDrag(event.clientX, event.clientY); layoutHandles();
  }, 380) };
}

function updateTableDrag(x, y) {
  if (!tableDrag) return;
  const ghost = $('#table-drag-ghost'); ghost.style.left = `${Math.min(x + 15, innerWidth - 230)}px`; ghost.style.top = `${Math.max(8, y - 30)}px`;
  const canvas = $('.canvas'), bounds = canvas.getBoundingClientRect(), paper = $('#paper').getBoundingClientRect();
  if (y < bounds.top + 35) canvas.scrollTop -= 14;
  else if (y > bounds.bottom - 35) canvas.scrollTop += 14;
  const marker = $('#table-drop-marker');
  if (x < paper.left - 25 || x > paper.right + 25 || y < bounds.top || y > bounds.bottom) { tableDrag.destination = null; marker.hidden = true; return; }
  const candidates = [];
  for (const container of $$('.table-container')) {
    const rect = container.getBoundingClientRect();
    const shells = [...container.querySelectorAll('.table-shell')].filter(shell => shell.dataset.table !== tableDrag.id);
    for (const shell of shells) candidates.push({ placement: container.dataset.placement, beforeId: shell.dataset.table, top: shell.getBoundingClientRect().top - 12, left: rect.left, width: rect.width });
    candidates.push({ placement: container.dataset.placement, beforeId: null, top: shells.length ? shells.at(-1).getBoundingClientRect().bottom + 12 : rect.top + rect.height / 2, left: rect.left, width: rect.width });
  }
  const closest = candidates.sort((a, b) => Math.abs(y - a.top) - Math.abs(y - b.top))[0];
  tableDrag.destination = closest; marker.hidden = false;
  marker.style.left = `${closest.left}px`; marker.style.top = `${closest.top}px`; marker.style.width = `${closest.width}px`;
}

function finishTableDrag(cancel = false) {
  if (tableHold) { clearTimeout(tableHold.timer); tableHold = null; }
  if (!tableDrag) return;
  const moving = tableDrag; tableDrag = null;
  document.body.classList.remove('table-moving'); $('#table-drag-ghost')?.remove(); $('#table-drop-marker')?.remove();
  $$('.table-lifted').forEach(element => element.classList.remove('table-lifted'));
  // Swallow only the click synthesized by this pointer gesture.
  setTimeout(() => { suppressHandleClick = false; }, 0);
  if (!cancel && moving.destination) {
    transaction(() => { moveTable(doc, moving.id, moving.destination.placement, moving.destination.beforeId); }, '表格已放置 · 可撤销');
  } else { layoutHandles(); if (cancel) announce('已取消移动'); }
}

document.addEventListener('pointerdown', event => {
  if (event.button !== 0) return;
  const target = event.target;
  if (!target.closest('#popover, #context-menu, [data-action="insert-picker"], #document-add')) closeMenus();
  // Ribbon buttons preserve the native text caret and the logical cell range.
  if (target.closest('[data-action], .tab, .table-handle, .col-handle, .row-handle, .edge-add')) event.preventDefault();
  const shell = target.closest('[data-table]');
  if (!shell) return;
  const current = doc.tables.find(item => item.id === shell.dataset.table);
  const cellElement = target.closest('[data-cell]');
  const resize = target.closest('[data-resize]');
  if (resize) {
    event.preventDefault(); flushEdit();
    if (activeId !== current.id) setSelection(current.id, { r: 0, c: +resize.dataset.resize });
    drag = { pointerId: event.pointerId, id: current.id, boundary: +resize.dataset.resize, x: event.clientX, before: clone(doc), widths: [...current.widths], width: shell.querySelector('table').getBoundingClientRect().width };
    resize.setPointerCapture(event.pointerId); resize.classList.add('dragging'); document.body.classList.add('resizing');
    const label = document.createElement('div'); label.className = 'resize-label'; label.id = 'resize-label'; document.body.append(label);
  } else if (cellElement && (event.ctrlKey || event.metaKey)) {
    event.preventDefault();
    toggleSelection(current.id, current.cells.find(item => item.id === cellElement.dataset.cell));
  } else if (event.shiftKey && cellElement) {
    event.preventDefault(); window.getSelection().removeAllRanges();
    const a = event.shiftKey && activeId === current.id ? anchor : { r: +cellElement.dataset.r, c: +cellElement.dataset.c };
    setSelection(current.id, a, { r: +cellElement.dataset.r, c: +cellElement.dataset.c }, 'cells');
    document.activeElement?.closest('.cell-content')?.blur();
  } else if (target.closest('[data-select-row]')) {
    const r = +target.closest('[data-select-row]').dataset.selectRow;
    const start = event.shiftKey && activeId === current.id ? anchor.r : r;
    setSelection(current.id, { r: start, c: 0 }, { r, c: current.cols - 1 }, 'row');
    selectionDrag = { id: current.id, anchor: { r: start, c: 0 }, kind: 'row' }; document.body.classList.add('selecting');
  } else if (target.closest('[data-select-col]')) {
    const c = +target.closest('[data-select-col]').dataset.selectCol;
    const start = event.shiftKey && activeId === current.id ? anchor.c : c;
    setSelection(current.id, { r: 0, c: start }, { r: current.rows - 1, c }, 'column');
    selectionDrag = { id: current.id, anchor: { r: 0, c: start }, kind: 'column' }; document.body.classList.add('selecting');
  } else if (target.closest('[data-select-table]')) {
    startTableHold(event, current, target.closest('[data-select-table]'));
  } else if (target.closest('.cell-content')) {
    const item = current.cells.find(item => item.id === cellElement.dataset.cell);
    if (activeId !== current.id || selectionKind !== 'caret' || !chosen().some(selected => selected.id === item.id)) setSelection(current.id, point(item), point(item), 'caret');
  }
});

document.addEventListener('pointermove', event => {
  if (tableHold && !tableDrag && Math.hypot(event.clientX - tableHold.x, event.clientY - tableHold.y) > 7) { clearTimeout(tableHold.timer); tableHold = null; }
  if (tableDrag) { updateTableDrag(event.clientX, event.clientY); return; }
  if (drag) {
    const current = doc.tables.find(item => item.id === drag.id);
    current.widths = [...drag.widths]; resizeColumns(current, drag.boundary, (event.clientX - drag.x) / drag.width * 100);
    const shell = $(`[data-table="${drag.id}"]`);
    shell.querySelectorAll('col').forEach((element, c) => { element.style.width = `${current.widths[c]}%`; });
    shell.querySelectorAll('.col-handle').forEach((element, c) => { element.style.width = `${current.widths[c]}%`; });
    const label = $('#resize-label'); label.textContent = `${current.widths[drag.boundary].toFixed(1)}% · 相邻列 ${current.widths[drag.boundary + 1].toFixed(1)}%`;
    label.style.left = `${Math.min(innerWidth - 180, event.clientX + 12)}px`; label.style.top = `${event.clientY - 32}px`;
    layoutHandles();
  } else if (selectionDrag) {
    const hit = document.elementFromPoint(event.clientX, event.clientY), shell = hit?.closest('[data-table]');
    if (shell?.dataset.table !== selectionDrag.id) return;
    const current = table(), a = selectionDrag.anchor, element = hit.closest('[data-cell]');
    if (selectionDrag.kind === 'row') {
      const handle = hit.closest('[data-select-row]'); const r = handle ? +handle.dataset.selectRow : element ? +element.dataset.r : null;
      if (r !== null) setSelection(current.id, a, { r, c: current.cols - 1 }, 'row', true);
    } else if (selectionDrag.kind === 'column') {
      const handle = hit.closest('[data-select-col]'); const c = handle ? +handle.dataset.selectCol : element ? +element.dataset.c : null;
      if (c !== null) setSelection(current.id, a, { r: current.rows - 1, c }, 'column', true);
    } else if (element) setSelection(current.id, a, { r: +element.dataset.r, c: +element.dataset.c }, 'cells', true);
  }
});

function finishPointer(cancel = false) {
  finishTableDrag(cancel);
  if (drag) {
    if (cancel) doc = drag.before; else remember(drag.before);
    drag = null; $('#resize-label')?.remove(); document.body.classList.remove('resizing'); render();
  }
  selectionDrag = null; document.body.classList.remove('selecting');
}
document.addEventListener('pointerup', () => finishPointer());
document.addEventListener('pointercancel', () => finishPointer(true));
window.addEventListener('blur', () => finishPointer(true));

document.addEventListener('click', event => {
  const target = event.target;
  if (suppressHandleClick && target.closest('[data-select-table]')) { event.preventDefault(); suppressHandleClick = false; return; }
  const actionButton = target.closest('[data-action]');
  if (actionButton && !actionButton.disabled) { action(actionButton.dataset.action, actionButton); return; }
  const tabButton = target.closest('[data-tab]');
  if (tabButton) { flushEdit(); tab = tabButton.dataset.tab; renderRibbon(); return; }
  const shell = target.closest('[data-table]');
  // Enter/Space activation has no pointerdown, so selection handles also
  // implement their action for keyboard-generated clicks.
  if (event.detail === 0 && shell) {
    const current = doc.tables.find(item => item.id === shell.dataset.table);
    const rowHandle = target.closest('[data-select-row]'), colHandle = target.closest('[data-select-col]');
    if (rowHandle) { const r = +rowHandle.dataset.selectRow; setSelection(current.id, { r, c: 0 }, { r, c: current.cols - 1 }, 'row'); return; }
    if (colHandle) { const c = +colHandle.dataset.selectCol; setSelection(current.id, { r: 0, c }, { r: current.rows - 1, c }, 'column'); return; }
    if (target.closest('[data-select-table]')) { setSelection(current.id, { r: 0, c: 0 }, { r: current.rows - 1, c: current.cols - 1 }, 'table'); return; }
  }
  if (target.closest('[data-add-row]')) {
    const current = doc.tables.find(item => item.id === shell.dataset.table), at = +target.closest('[data-add-row]').dataset.addRow;
    setSelection(current.id, { r: Math.min(at, current.rows - 1), c: 0 }, undefined, 'row');
    action(at >= current.rows ? 'row-after' : 'row-before');
  } else if (target.closest('[data-add-col]')) {
    const current = doc.tables.find(item => item.id === shell.dataset.table), at = +target.closest('[data-add-col]').dataset.addCol;
    setSelection(current.id, { r: 0, c: Math.min(at, current.cols - 1) }, undefined, 'column');
    action(at >= current.cols ? 'col-after' : 'col-before');
  } else if (target.closest('.grid-square')) {
    const square = target.closest('.grid-square'); addTable(+square.dataset.row, +square.dataset.col, $('#picker-header').checked);
  } else if (target.closest('[data-close-dialog]')) $('#insert-dialog').close();
});

$('#document-add').addEventListener('click', () => { flushEdit(); openPicker(); });
$('#reset').addEventListener('click', () => transaction(() => { doc = sampleDocument(); activeId = doc.tables[0].id; explicitSelection = null; selection = { r0: 1, r1: 1, c0: 0, c1: 0 }; selectionKind = 'caret'; }, '已恢复初始示例 · 可撤销'));
$('#popover').addEventListener('pointerover', event => { const square = event.target.closest('.grid-square'); if (square) highlightPicker(+square.dataset.row, +square.dataset.col); });
$('#insert-form').addEventListener('submit', event => { event.preventDefault(); const data = new FormData(event.target); $('#insert-dialog').close(); addTable(+data.get('rows'), +data.get('cols'), data.has('header')); });

$('#paper').addEventListener('focusin', event => {
  const element = event.target.closest('.cell-content'); if (!element) return;
  const current = doc.tables.find(item => item.id === element.closest('[data-table]').dataset.table);
  const item = current.cells.find(item => item.id === element.closest('[data-cell]').dataset.cell);
  if (activeId !== current.id || selectionKind !== 'caret' || !chosen().some(selected => selected.id === item.id)) setSelection(current.id, point(item), point(item), 'caret');
  if (!editingBefore) editingBefore = clone(doc);
});
$('#paper').addEventListener('focusout', event => { if (event.target.matches('.cell-content')) flushEdit(); });
$('#paper').addEventListener('beforeinput', event => { if (event.target.matches('.cell-content') && !editingBefore) editingBefore = clone(doc); });
$('#paper').addEventListener('input', event => {
  if (!event.target.matches('.cell-content')) return;
  const current = doc.tables.find(item => item.id === event.target.closest('[data-table]').dataset.table);
  const item = current.cells.find(item => item.id === event.target.closest('[data-cell]').dataset.cell);
  item.text = event.target.innerText.replace(/\r\n/g, '\n');
  save(); updateHistoryButtons(); requestAnimationFrame(layoutHandles);
});
$('#paper').addEventListener('paste', event => {
  const element = event.target.closest('.cell-content'); if (!element) return;
  event.preventDefault();
  // Plain text avoids importing arbitrary markup and keeps the prototype model exact.
  const text = event.clipboardData.getData('text/plain');
  const native = window.getSelection(); if (!native.rangeCount) return;
  if (!editingBefore) editingBefore = clone(doc);
  const caret = native.getRangeAt(0); caret.deleteContents(); const textNode = document.createTextNode(text); caret.insertNode(textNode); caret.setStartAfter(textNode); caret.collapse(true); native.removeAllRanges(); native.addRange(caret);
  element.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertFromPaste' }));
});
$('#paper').addEventListener('contextmenu', event => { const element = event.target.closest('[data-cell]'); if (element) openContextMenu(event, element); });

$('#inspector-content').addEventListener('change', event => {
  const input = event.target, current = table(); if (!current) return;
  if (input.id === 'header-toggle') transaction(() => { current.header = input.checked; });
  else if (input.id === 'banded-toggle') transaction(() => { current.banded = input.checked; });
  else if (input.id === 'border-style') transaction(() => { current.borders = input.value; });
  else if (input.id === 'vertical-align') transaction(() => { chosen().forEach(item => { item.valign = input.value; }); });
  else if (input.id === 'cell-fill') transaction(() => { chosen().forEach(item => { item.fill = input.value; }); });
  else if (input.id === 'column-width') {
    const value = Number(input.value), c = range().c0;
    if (!Number.isFinite(value) || value <= 0) { renderInspector(); return; }
    transaction(() => {
      if (c < current.cols - 1) resizeColumns(current, c, value - current.widths[c]);
      else resizeColumns(current, c - 1, current.widths[c] - value);
    });
  }
});

document.addEventListener('keydown', event => {
  if (event.isComposing || event.keyCode === 229) return;
  const input = event.target.closest('input, select, textarea');
  if (event.key === 'Escape') {
    if (tableHold || tableDrag) { finishTableDrag(true); return; }
    if (drag) finishPointer(true);
    const wasOpen = !$('#popover').hidden || !$('#context-menu').hidden;
    closeMenus(); if (wasOpen) $('#document-add').focus({ preventScroll: true });
    if (selectionKind !== 'caret' && !wasOpen) { explicitSelection = null; selectionKind = 'caret'; paintSelection(); renderRibbon(); renderInspector(); updateStatus(); }
    return;
  }
  if ((event.ctrlKey || event.metaKey) && !input && ['z', 'y'].includes(event.key.toLowerCase())) {
    event.preventDefault(); action(event.key.toLowerCase() === 'y' || event.shiftKey ? 'redo' : 'undo'); return;
  }
  if (!$('#popover').hidden && event.target.closest('#popover')) {
    if (event.target.closest('input') || event.target.closest('.popover-footer')) return;
    if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) {
      event.preventDefault();
      const cols = Math.max(1, Math.min(10, pickerSize.cols + (event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0)));
      const rows = Math.max(1, Math.min(8, pickerSize.rows + (event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0)));
      highlightPicker(rows, cols); $$('.grid-square').forEach(element => { element.tabIndex = +element.dataset.row === rows && +element.dataset.col === cols ? 0 : -1; }); $('.grid-square[tabindex="0"]').focus(); return;
    }
    if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); addTable(pickerSize.rows, pickerSize.cols, $('#picker-header').checked); return; }
  }
  if (!$('#context-menu').hidden && event.target.closest('#context-menu') && ['ArrowUp', 'ArrowDown'].includes(event.key)) {
    event.preventDefault(); const options = [...$('#context-menu').querySelectorAll('button:not(:disabled)')]; const index = options.indexOf(document.activeElement); options[(index + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length].focus(); return;
  }
  if (input || $('#insert-dialog').open) return;
  const resize = event.target.closest('[data-resize]');
  if (resize && ['ArrowLeft', 'ArrowRight'].includes(event.key)) {
    event.preventDefault(); const current = doc.tables.find(item => item.id === resize.closest('[data-table]').dataset.table), boundary = +resize.dataset.resize;
    transaction(() => { resizeColumns(current, boundary, event.key === 'ArrowLeft' ? -1 : 1); });
    $(`[data-table="${current.id}"] [data-resize="${boundary}"]`)?.focus(); return;
  }
  if (event.key === 'Tab' && event.target.closest('.cell-content')) {
    event.preventDefault(); const current = table(), cells = [...current.cells].sort((a, b) => a.r - b.r || a.c - b.c);
    const currentId = event.target.closest('[data-cell]').dataset.cell, index = cells.findIndex(item => item.id === currentId);
    const next = cells[index + (event.shiftKey ? -1 : 1)];
    if (next) focusCell(next.r, next.c);
    else if (!event.shiftKey) {
      if (current.rows >= 100) { announce('预览最多支持 100 行'); return; }
      const r = current.rows; transaction(() => { insertRows(current, r); }); focusCell(r, 0);
    } else $('#document-add').focus();
    return;
  }
  if (['Delete', 'Backspace'].includes(event.key) && selectionKind !== 'caret' && table() && (event.target === document.body || event.target.closest('[data-table]'))) { event.preventDefault(); action('clear'); }
});

window.addEventListener('resize', () => requestAnimationFrame(layoutHandles));
window.addEventListener('beforeunload', () => { flushEdit(); clearTimeout(saveTimer); try { localStorage.setItem(storageKey, JSON.stringify(doc)); } catch { /* Already reported by save(). */ } });
render();
