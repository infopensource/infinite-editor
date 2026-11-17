// Standalone interaction prototype. This model is deliberately separate from
// the production Markdown schema: spans must be persisted before integration.
let nextId = 1;
const id = () => `cell-${Date.now().toString(36)}-${nextId++}`;
export const clone = value => structuredClone(value);
export const cell = (r, c, text = '', extra = {}) => ({ id: id(), r, c, rs: 1, cs: 1, text, align: 'left', valign: 'top', fill: '', bold: false, ...extra });

export function createTable(rows = 3, cols = 3, header = false) {
  return {
    id: `table-${id()}`, rows, cols, header, banded: false, borders: 'all',
    widths: Array(cols).fill(100 / cols),
    cells: Array.from({ length: rows * cols }, (_, i) => cell(Math.floor(i / cols), i % cols)),
  };
}

export function sampleDocument() {
  const table = createTable(6, 4, true);
  const content = [
    ['章节', '核心问题', '材料与论据', '进度'],
    ['引言', '研究背景与论文主张', '课程阅读、研究问题', '已完成'],
    ['理论框架', '比较两种理论的解释力', '核心文献与概念定义', '撰写中'],
    ['案例分析', '理论如何解释具体案例？', '案例资料、数据与反例', '待开始'],
    ['讨论', '适用边界与可能的局限', '对比分析、补充文献', '待开始'],
    ['结论', '回应问题，总结论证', '主要发现与后续方向', '待开始'],
  ];
  table.widths = [17, 34, 33, 16];
  table.cells.forEach(item => { item.text = content[item.r][item.c]; });
  return { version: 1, tables: [table] };
}

export function grid(table) {
  const result = Array.from({ length: table.rows }, () => Array(table.cols).fill(null));
  for (const item of table.cells) {
    for (let r = item.r; r < item.r + item.rs; r++) {
      for (let c = item.c; c < item.c + item.cs; c++) {
        if (!result[r] || c >= table.cols || result[r][c]) throw new Error('Invalid table span');
        result[r][c] = item;
      }
    }
  }
  return result;
}

function fillGaps(table) {
  const slots = grid(table);
  for (let r = 0; r < table.rows; r++) for (let c = 0; c < table.cols; c++) {
    if (!slots[r][c]) table.cells.push(cell(r, c));
  }
  table.cells.sort((a, b) => a.r - b.r || a.c - b.c);
}

export function normalizeRange(table, a, b = a) {
  const clamp = (value, max) => Math.max(0, Math.min(value, max - 1));
  const result = {
    r0: clamp(Math.min(a.r, b.r), table.rows), r1: clamp(Math.max(a.r, b.r), table.rows),
    c0: clamp(Math.min(a.c, b.c), table.cols), c1: clamp(Math.max(a.c, b.c), table.cols),
  };
  // A selection always includes every merged cell that it intersects.
  let changed;
  do {
    changed = false;
    for (const item of table.cells) {
      if (item.r > result.r1 || item.r + item.rs - 1 < result.r0 || item.c > result.c1 || item.c + item.cs - 1 < result.c0) continue;
      const next = { r0: Math.min(result.r0, item.r), r1: Math.max(result.r1, item.r + item.rs - 1), c0: Math.min(result.c0, item.c), c1: Math.max(result.c1, item.c + item.cs - 1) };
      if (JSON.stringify(result) !== JSON.stringify(next)) { Object.assign(result, next); changed = true; }
    }
  } while (changed);
  return result;
}

export const selectedCells = (table, range) => table.cells.filter(item => item.r >= range.r0 && item.r <= range.r1 && item.c >= range.c0 && item.c <= range.c1);

export function insertRows(table, at, count = 1) {
  for (const item of table.cells) {
    if (item.r >= at) item.r += count;
    else if (item.r + item.rs > at) item.rs += count;
  }
  table.rows += count;
  fillGaps(table);
}

export function insertColumns(table, at, count = 1) {
  for (const item of table.cells) {
    if (item.c >= at) item.c += count;
    else if (item.c + item.cs > at) item.cs += count;
  }
  table.cols += count;
  const available = 100 / table.cols;
  table.widths = table.widths.map(width => width * (100 - count * available) / 100);
  table.widths.splice(at, 0, ...Array(count).fill(available));
  fillGaps(table);
}

function removeAxis(table, start, end, axis, span, dimension) {
  if (end - start + 1 >= table[dimension]) return false;
  const count = end - start + 1;
  table.cells = table.cells.filter(item => {
    const last = item[axis] + item[span] - 1;
    const overlap = Math.max(0, Math.min(last, end) - Math.max(item[axis], start) + 1);
    item[span] -= overlap;
    item[axis] = item[axis] > end ? item[axis] - count : Math.min(item[axis], start);
    return item[span] > 0;
  });
  table[dimension] -= count;
  fillGaps(table);
  return true;
}

export const deleteRows = (table, start, end = start) => removeAxis(table, start, end, 'r', 'rs', 'rows');
export function deleteColumns(table, start, end = start) {
  if (!removeAxis(table, start, end, 'c', 'cs', 'cols')) return false;
  table.widths.splice(start, end - start + 1);
  const sum = table.widths.reduce((a, b) => a + b, 0);
  table.widths = table.widths.map(width => width / sum * 100);
  return true;
}

export function mergeCells(table, range) {
  const chosen = selectedCells(table, range).sort((a, b) => a.r - b.r || a.c - b.c);
  if (chosen.length < 2) return false;
  const first = chosen[0];
  first.text = chosen.map(item => item.text).filter(Boolean).join('\n');
  first.rs = range.r1 - range.r0 + 1;
  first.cs = range.c1 - range.c0 + 1;
  const removed = new Set(chosen.slice(1).map(item => item.id));
  table.cells = table.cells.filter(item => !removed.has(item.id));
  return true;
}

export function splitCells(table, range) {
  const chosen = selectedCells(table, range);
  if (!chosen.some(item => item.rs > 1 || item.cs > 1)) return false;
  chosen.forEach(item => { item.rs = 1; item.cs = 1; });
  fillGaps(table);
  return true;
}

export function resizeColumns(table, boundary, delta) {
  const first = table.widths[boundary], second = table.widths[boundary + 1];
  const minimum = Math.min(6, 50 / table.cols);
  const actual = Math.max(minimum - first, Math.min(delta, second - minimum));
  table.widths[boundary] = first + actual;
  table.widths[boundary + 1] = second - actual;
}

export function moveTable(doc, id, placement, beforeId = null) {
  const item = doc.tables.find(table => table.id === id);
  if (!item || !['intro', 'plan', 'notes'].includes(placement) || beforeId === id) return false;
  const others = doc.tables.filter(table => table.id !== id);
  if (beforeId && !others.some(table => table.id === beforeId && (table.placement || 'plan') === placement)) return false;
  const group = others.filter(table => (table.placement || 'plan') === placement);
  const before = beforeId ? others.findIndex(table => table.id === beforeId) : group.length ? others.indexOf(group.at(-1)) + 1 : others.length;
  others.splice(before, 0, item);
  if ((item.placement || 'plan') === placement && others.every((table, index) => table.id === doc.tables[index].id)) return false;
  item.placement = placement;
  const order = { intro: 0, plan: 1, notes: 2 };
  doc.tables = others.sort((a, b) => order[a.placement || 'plan'] - order[b.placement || 'plan']);
  return true;
}

export function validateDocument(doc) {
  if (doc?.version !== 1 || !Array.isArray(doc.tables) || doc.tables.length > 30) return false;
  try {
    for (const table of doc.tables) {
      if (table.placement && !['intro', 'plan', 'notes'].includes(table.placement)) return false;
      if (!Number.isInteger(table.rows) || table.rows < 1 || table.rows > 100 || !Number.isInteger(table.cols) || table.cols < 1 || table.cols > 20) return false;
      if (table.widths.length !== table.cols || table.widths.some(width => !Number.isFinite(width) || width <= 0) || Math.abs(table.widths.reduce((a, b) => a + b, 0) - 100) > 0.01) return false;
      if (table.cells.some(item => !Number.isInteger(item.r) || !Number.isInteger(item.c) || !Number.isInteger(item.rs) || !Number.isInteger(item.cs) || item.r < 0 || item.c < 0 || item.rs < 1 || item.cs < 1 || typeof item.text !== 'string')) return false;
      if (grid(table).some(row => row.some(item => !item))) return false;
    }
    return true;
  } catch { return false; }
}
