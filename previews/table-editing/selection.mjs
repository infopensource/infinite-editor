import { normalizeRange, selectedCells } from './model.mjs';

export function boundsOf(table, cells) {
  if (!cells.length) return { r0: 0, r1: 0, c0: 0, c1: 0 };
  return normalizeRange(table,
    { r: Math.min(...cells.map(item => item.r)), c: Math.min(...cells.map(item => item.c)) },
    { r: Math.max(...cells.map(item => item.r + item.rs - 1)), c: Math.max(...cells.map(item => item.c + item.cs - 1)) });
}

export function toggleCell(ids, id) {
  const result = new Set(ids);
  if (result.has(id)) result.delete(id); else result.add(id);
  return result;
}

export function isRectangle(table, cells, bounds = boundsOf(table, cells)) {
  const ids = new Set(cells.map(item => item.id));
  return cells.length > 0 && selectedCells(table, bounds).every(item => ids.has(item.id));
}

export function selectedAxis(cells, axis) {
  const span = axis === 'r' ? 'rs' : 'cs';
  return [...new Set(cells.flatMap(item => Array.from({ length: item[span] }, (_, index) => item[axis] + index)))].sort((a, b) => a - b);
}
