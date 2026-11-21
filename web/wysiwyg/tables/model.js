// Logical table operations. Rich inline content is retained on each cell by the adapter.
let nextId = 1;
const id = () => `cell-${Date.now().toString(36)}-${nextId++}`;
export const clone = value => structuredClone(value);
export const cell = (r, c, text = '', extra = {}) => ({ id: id(), r, c, rs: 1, cs: 1, text, align: null, valign: 'top', fill: '', bold: false, ...extra });

export function createTable(rows = 3, cols = 3, header = false) {
  return {
    id: `table-${id()}`, rows, cols, header, banded: false, borders: 'all',
    widths: Array(cols).fill(100 / cols),
    cells: Array.from({ length: rows * cols }, (_, i) => cell(Math.floor(i / cols), i % cols)),
  };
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
  if (table.widthsMm?.length) {
    const typicalWidth = table.widthsMm.reduce((sum, width) => sum + width, 0) / (table.cols - count);
    table.widthsMm.splice(at, 0, ...Array(count).fill(typicalWidth));
  }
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
  table.widthsMm?.splice(start, end - start + 1);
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
  if (table.widthsMm?.length) {
    const total = table.widthsMm.reduce((sum, width) => sum + width, 0);
    const pair = table.widthsMm[boundary] + table.widthsMm[boundary + 1];
    const firstMm = Math.max(0.1, Math.min(pair - 0.1, table.widthsMm[boundary] + actual * total / 100));
    table.widthsMm[boundary] = firstMm;
    table.widthsMm[boundary + 1] = pair - firstMm;
  }
}
