import { Fragment } from 'prosemirror-model';
import { TextSelection, Selection } from 'prosemirror-state';
import { closeHistory } from 'prosemirror-history';
import { insertRows, insertColumns, deleteRows, deleteColumns, mergeCells, splitCells, resizeColumns } from './model.js';
import { TableSelection, selectedTable, readTable, writeTable, completeRectangle } from './state.js';

export function tableCommand(name, value) {
  return (state, dispatch) => {
    const context = selectedTable(state);
    if (!context || !context.cells.length) return false;
    const { model, cells, node, pos } = context;
    const rowIds = [...new Set(cells.flatMap(item => Array.from({ length: item.rs }, (_, index) => item.r + index)))].sort((a, b) => a - b);
    const colIds = [...new Set(cells.flatMap(item => Array.from({ length: item.cs }, (_, index) => item.c + index)))].sort((a, b) => a - b);
    const bounds = completeRectangle(model, cells);
    if (name === 'merge' && (cells.length < 2 || !bounds)) return false;
    if (name === 'split' && !cells.some(item => item.rs > 1 || item.cs > 1)) return false;
    if (['row-before', 'row-after'].includes(name) && model.rows >= 100) return false;
    if (['col-before', 'col-after'].includes(name) && model.cols >= 20) return false;
    if (!dispatch) return true;
    const transaction = closeHistory(state.tr).setMeta('infinite-structural-command', true).setMeta('uiEvent', 'table');
    let focus = { r: cells[0].r, c: cells[0].c }, selectionCells = null, remove = name === 'delete-table';
    if (name === 'row-before' || name === 'row-after') {
      const at = name === 'row-before' ? rowIds[0] : rowIds.at(-1) + 1; insertRows(model, at); focus.r = at;
      selectionCells = model.cells.filter(item => item.r === at);
    } else if (name === 'col-before' || name === 'col-after') {
      const at = name === 'col-before' ? colIds[0] : colIds.at(-1) + 1; insertColumns(model, at); model.align.splice(at, 0, null); focus.c = at;
      selectionCells = model.cells.filter(item => item.c === at);
    } else if (name === 'delete-rows') {
      for (const row of [...rowIds].reverse()) if (!deleteRows(model, row)) { remove = true; break; }
    } else if (name === 'delete-cols') {
      for (const col of [...colIds].reverse()) { if (!deleteColumns(model, col)) { remove = true; break; } model.align.splice(col, 1); }
    } else if (name === 'clear') {
      const selected = state.selection instanceof TableSelection ? state.selection : new TableSelection(state.doc, pos, cells.map(item => item.pos));
      selected.replace(transaction);
      transaction.setSelection(selected.map(transaction.doc, transaction.mapping));
      dispatch(transaction.scrollIntoView()); return true;
    } else if (name === 'merge') {
      let content = Fragment.empty;
      for (const item of [...cells].sort((a, b) => a.r - b.r || a.c - b.c)) {
        if (!item.content.size) continue;
        if (content.size) content = content.append(Fragment.from(state.schema.nodes.hard_break.create()));
        content = content.append(item.content);
      }
      const first = model.cells.find(item => item.r === bounds.r0 && item.c === bounds.c0);
      mergeCells(model, bounds); first.content = content; focus = { r: first.r, c: first.c }; selectionCells = [first];
    } else if (name === 'split') {
      for (const item of [...cells]) splitCells(model, { r0: item.r, r1: item.r + item.rs - 1, c0: item.c, c1: item.c + item.cs - 1 });
    } else if (name === 'distribute') model.widths = Array(model.cols).fill(100 / model.cols);
    else if (name === 'resize') {
      if (!value || !Number.isInteger(value.boundary) || value.boundary < 0 || value.boundary >= model.cols - 1 || !Number.isFinite(value.delta)) return false;
      resizeColumns(model, value.boundary, value.delta);
    } else if (name === 'header') model.header = value ?? !model.header;
    else if (name === 'banded') model.banded = value ?? !model.banded;
    else if (name === 'borders') { if (!['all', 'outer', 'none'].includes(value)) return false; model.borders = value; }
    else if (name === 'fill') { if (value !== null && !/^#[\da-fA-F]{6}$/.test(value)) return false; cells.forEach(item => { item.fill = value; }); }
    else if (name === 'valign') { if (!['top', 'middle', 'bottom'].includes(value)) return false; cells.forEach(item => { item.valign = value; }); }
    else if (!remove) return false;
    if (remove) {
      transaction.delete(pos, pos + node.nodeSize);
      if (!transaction.doc.childCount) transaction.insert(0, state.schema.nodes.paragraph.create());
      transaction.setSelection(Selection.near(transaction.doc.resolve(Math.min(pos, transaction.doc.content.size))));
    } else {
      const replacement = writeTable(state.schema, model);
      transaction.replaceWith(pos, pos + node.nodeSize, replacement);
      const updated = readTable(replacement, pos);
      const select = selectionCells ? updated.cells.filter(item => selectionCells.some(selected => selected.r === item.r && selected.c === item.c))
        : updated.cells.filter(item => cells.some(selected => selected.r === item.r && selected.c === item.c));
      if (select.length && (selectionCells || state.selection instanceof TableSelection)) transaction.setSelection(new TableSelection(transaction.doc, pos, select.map(item => item.pos)));
      else {
        const item = updated.cells.find(item => item.r === Math.min(focus.r, model.rows - 1) && item.c === Math.min(focus.c, model.cols - 1)) || updated.cells[0];
        transaction.setSelection(TextSelection.create(transaction.doc, item.pos + 1));
      }
    }
    dispatch(transaction.scrollIntoView()); return true;
  };
}

export function moveTable(state, dispatch, from, to) {
  const node = state.doc.nodeAt(from);
  if (node?.type.name !== 'table' || to >= from && to <= from + node.nodeSize) return false;
  const $target = state.doc.resolve(to);
  if (!$target.parent.canReplaceWith($target.index(), $target.index(), node.type)) return false;
  if (!dispatch) return true;
  const transaction = closeHistory(state.tr).setMeta('infinite-structural-command', true);
  transaction.delete(from, from + node.nodeSize);
  const target = transaction.mapping.map(to, -1);
  transaction.insert(target, node);
  const model = readTable(node, target);
  transaction.setSelection(new TableSelection(transaction.doc, target, model.cells.map(item => item.pos)));
  dispatch(transaction.scrollIntoView()); return true;
}

export function tableTab(direction) {
  return (state, dispatch) => {
    const context = selectedTable(state); if (!context) return false;
    const { model, cells } = context, index = model.cells.findIndex(item => item.id === cells[0]?.id);
    const next = model.cells[index + direction];
    if (next) { dispatch?.(state.tr.setSelection(TextSelection.create(state.doc, next.pos + 1)).scrollIntoView()); return true; }
    if (direction > 0) {
      return tableCommand('row-after')(state, dispatch && (transaction => {
        const updated = selectedTable({ doc: transaction.doc, selection: transaction.selection });
        const first = updated?.cells[0]; if (first) transaction.setSelection(TextSelection.create(transaction.doc, first.pos + 1));
        dispatch(transaction);
      }));
    }
    return true;
  };
}
