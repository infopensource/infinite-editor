import test from 'node:test';
import assert from 'node:assert/strict';
import { createTable, grid, normalizeRange, insertRows, insertColumns, deleteRows, deleteColumns, mergeCells, splitCells, resizeColumns, moveTable, validateDocument } from './model.mjs';
import { toggleCell, boundsOf, isRectangle, selectedAxis } from './selection.mjs';

const valid = table => assert.equal(validateDocument({ version: 1, tables: [table] }), true);

test('disjoint selections toggle independently and cannot merge unselected cells', () => {
  const table = createTable(4, 4), first = grid(table)[0][0], last = grid(table)[3][3];
  let ids = toggleCell([first.id], last.id);
  const chosen = table.cells.filter(item => ids.has(item.id));
  assert.equal(isRectangle(table, chosen), false);
  assert.deepEqual(selectedAxis(chosen, 'r'), [0, 3]);
  assert.deepEqual(selectedAxis(chosen, 'c'), [0, 3]);
  assert.deepEqual(boundsOf(table, chosen), { r0: 0, r1: 3, c0: 0, c1: 3 });
  ids = toggleCell(ids, first.id);
  assert.deepEqual([...ids], [last.id]);
  assert.equal(isRectangle(table, [last]), true);
  assert.equal(toggleCell(ids, last.id).size, 0);
});

test('moving tables changes placement and ordering without changing their contents', () => {
  const first = createTable(2, 2), second = createTable(3, 3), third = createTable(1, 1);
  const doc = { version: 1, tables: [first, second, third] };
  first.cells[0].text = '保留内容';
  assert.equal(moveTable(doc, third.id, 'plan', first.id), true);
  assert.deepEqual(doc.tables.map(item => item.id), [third.id, first.id, second.id]);
  assert.equal(moveTable(doc, first.id, 'notes'), true);
  assert.equal(doc.tables.at(-1).placement, 'notes');
  assert.equal(doc.tables.at(-1).cells[0].text, '保留内容');
  assert.equal(moveTable(doc, first.id, 'notes'), false);
  assert.equal(moveTable(doc, first.id, 'plan', first.id), false);
  assert.equal(validateDocument(doc), true);
});

test('merging retains all text and splitting restores the rectangle', () => {
  const table = createTable(3, 3);
  table.cells.filter(item => item.r < 2 && item.c < 2).forEach((item, index) => { item.text = String(index + 1); });
  const range = normalizeRange(table, { r: 0, c: 0 }, { r: 1, c: 1 });
  assert.equal(mergeCells(table, range), true);
  assert.equal(table.cells.length, 6);
  assert.equal(grid(table)[1][1].text, '1\n2\n3\n4');
  assert.deepEqual(normalizeRange(table, { r: 1, c: 1 }), range);
  valid(table);
  splitCells(table, range);
  assert.equal(table.cells.length, 9);
  assert.equal(grid(table)[0][0].text, '1\n2\n3\n4');
  assert.equal(grid(table)[1][1].text, '');
  valid(table);
});

test('selection expands transitively around intersecting merged cells', () => {
  const table = createTable(4, 4);
  mergeCells(table, normalizeRange(table, { r: 0, c: 0 }, { r: 1, c: 1 }));
  mergeCells(table, normalizeRange(table, { r: 2, c: 1 }, { r: 3, c: 2 }));
  assert.deepEqual(normalizeRange(table, { r: 1, c: 0 }, { r: 2, c: 1 }), { r0: 0, r1: 3, c0: 0, c1: 2 });
});

test('insert and delete inside merged cells retain content and coverage', () => {
  const table = createTable(4, 4);
  grid(table)[0][0].text = '保留正文';
  mergeCells(table, normalizeRange(table, { r: 0, c: 0 }, { r: 2, c: 2 }));
  insertRows(table, 1); insertColumns(table, 1);
  assert.equal(grid(table)[0][0].rs, 4);
  assert.equal(grid(table)[0][0].cs, 4);
  valid(table);
  deleteRows(table, 0, 1); deleteColumns(table, 0, 1);
  assert.equal(grid(table)[0][0].text, '保留正文');
  assert.equal(grid(table)[0][0].rs, 2);
  assert.equal(grid(table)[0][0].cs, 2);
  valid(table);
});

test('removing all rows or columns signals table deletion without mutating it', () => {
  const table = createTable(2, 3), before = JSON.stringify(table);
  assert.equal(deleteRows(table, 0, 1), false);
  assert.equal(deleteColumns(table, 0, 2), false);
  assert.equal(JSON.stringify(table), before);
});

test('column dragging preserves total width and clamps extreme moves', () => {
  const table = createTable(2, 4);
  resizeColumns(table, 0, 1000); valid(table);
  assert.ok(table.widths[1] >= 6);
  assert.equal(table.widths[2], 25);
  resizeColumns(table, 0, -1000); valid(table);
  assert.ok(table.widths[0] >= 6);
});

test('mixed structural operations keep complete nonoverlapping coverage', () => {
  let seed = 71;
  const random = max => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed % max; };
  const table = createTable(5, 5);
  for (let i = 0; i < 400; i++) {
    const operation = random(7);
    const r = random(table.rows), c = random(table.cols);
    if (operation === 0 && table.rows < 15) insertRows(table, r);
    else if (operation === 1 && table.cols < 12) insertColumns(table, c);
    else if (operation === 2 && table.rows > 1) deleteRows(table, r);
    else if (operation === 3 && table.cols > 1) deleteColumns(table, c);
    else if (operation === 4) mergeCells(table, normalizeRange(table, { r, c }, { r: random(table.rows), c: random(table.cols) }));
    else if (operation === 5) splitCells(table, normalizeRange(table, { r, c }));
    else if (operation === 6 && table.cols > 1) resizeColumns(table, random(table.cols - 1), random(60) - 30);
    valid(table);
  }
});
