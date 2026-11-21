import { Fragment } from 'prosemirror-model';
import { Selection } from 'prosemirror-state';
import { closeHistory } from 'prosemirror-history';
import { insertRows, insertColumns, deleteRows, deleteColumns, mergeCells, splitCells, resizeColumns } from './model.js';
import { TableSelection, selectedTable, readTable, writeTable, completeRectangle, cellCaret } from './state.js';
import { sizeMm, sizePt } from './format.js';

const ribbonButtons = new Set([
  'row-before', 'row-after', 'col-before', 'col-after', 'delete-rows', 'delete-cols',
  'merge', 'split', 'clear', 'delete-table', 'select-all', 'distribute', 'header', 'banded', 'page-break',
  'layout', 'delete-menu',
]);
const horizontalAlignments = ['left', 'center', 'right', 'justify'];
const verticalAlignments = ['top', 'middle', 'bottom'];
const borderStyles = ['all', 'outer', 'none'];

export function parseTableRibbonCommand(command) {
  const parts = command.split(':');
  const [prefix, action, value] = parts;
  if (prefix !== 'table_edit') return null;
  if (parts.length === 2 && ribbonButtons.has(action)) return { action };
  if (parts.length !== 3) return null;
  if (action === 'fill' && (value === 'none' || /^#[\da-f]{6}$/i.test(value))) {
    return { action, value: value === 'none' ? null : value };
  }
  if ((action === 'align' && horizontalAlignments.includes(value))
    || (action === 'valign' && verticalAlignments.includes(value))
    || (action === 'borders' && borderStyles.includes(value))) return { action, value };
  return null;
}

export function tableRibbonContext(state) {
  const context = selectedTable(state);
  return context && state.selection.to <= context.pos + context.node.nodeSize ? context : null;
}

export function tablePageBreakRow(context) {
  const row = context?.cells[0]?.r;
  if (!context?.topLevel || !row || !context.cells.every(cell => cell.r === row)) return null;
  return context.model.cells.some(cell => cell.r < row && cell.r + cell.rs > row) ? null : row;
}

export function canEditTable(context, name) {
  if (!context?.cells.length) return false;
  const { model, cells } = context;
  switch (name) {
    case 'page-break': return tablePageBreakRow(context) !== null;
    case 'merge': {
      const bounds = cells.length > 1 && completeRectangle(model, cells);
      return !!bounds && !model.pageBreaks.slice(bounds.r0 + 1, bounds.r1 + 1).includes(true);
    }
    case 'split': return cells.some(item => item.rs > 1 || item.cs > 1);
    case 'row-before':
    case 'row-after': return model.rows < 100;
    case 'col-before':
    case 'col-after': return model.cols < 20;
    case 'distribute': return model.cols > 1;
    default: return true;
  }
}

export function tableRibbonCommand(name) {
  const command = parseTableRibbonCommand(name);
  if (!command) return null;
  return (state, dispatch) => tableRibbonContext(state) !== null
    && tableCommand(command.action, command.value)(state, dispatch);
}

export function selectedTableAxes(cells) {
  const indices = (start, span) => [...new Set(cells.flatMap(cell =>
    Array.from({ length: cell[span] }, (_, offset) => cell[start] + offset)))].sort((left, right) => left - right);
  return { rowIds: indices('r', 'rs'), colIds: indices('c', 'cs') };
}

export function applyTableDimensions(state, dispatch, context, changes) {
  if (!context?.cells.length) return false;
  const { model, cells, pos, node } = context;
  const { rowIds, colIds } = selectedTableAxes(cells);
  const { rowHeightMm, columnWidthMm, borderWidthPt, measuredWidthMm } = changes;
  if (rowHeightMm != null && !sizeMm(rowHeightMm) || columnWidthMm != null && !sizeMm(columnWidthMm)
    || borderWidthPt != null && !sizePt(borderWidthPt)) return false;

  const transaction = closeHistory(state.tr).setMeta('infinite-structural-command', true);
  if (rowHeightMm !== undefined) {
    for (const row of rowIds) {
      if (model.rowHeightsMm[row] !== rowHeightMm) {
        transaction.setNodeAttribute(model.rowPositions[row], 'heightMm', rowHeightMm);
      }
    }
  }
  if (columnWidthMm === null && model.widthsMm.length) {
    transaction.setNodeAttribute(pos, 'widthsMm', []);
    transaction.setNodeAttribute(pos, 'widths', model.widths);
  } else if (columnWidthMm !== undefined && columnWidthMm !== null) {
    if (!model.widthsMm.length && !(measuredWidthMm > 0 && Number.isFinite(measuredWidthMm))) return false;
    const widths = model.widthsMm.length ? model.widthsMm
      : model.widths.map(percent => Math.round(measuredWidthMm * percent) / 100);
    const updated = [...widths];
    for (const column of colIds) updated[column] = columnWidthMm;
    if (!updated.every(sizeMm)) return false;
    if (updated.some((width, column) => width !== node.attrs.widthsMm[column])) {
      transaction.setNodeAttribute(pos, 'widthsMm', updated);
    }
  }
  if (borderWidthPt !== undefined && model.borderWidthPt !== borderWidthPt) {
    transaction.setNodeAttribute(pos, 'borderWidthPt', borderWidthPt);
  }
  if (!transaction.docChanged) return false;
  dispatch(transaction);
  return true;
}

export function tableCommand(name, value) {
  return (state, dispatch) => {
    const context = selectedTable(state);
    if (!canEditTable(context, name)) return false;
    const { model, cells, node, pos } = context;
    if (!dispatch) return true;
    if (name === 'select-all') {
      dispatch(state.tr.setSelection(new TableSelection(state.doc, pos, model.cells.map(cell => cell.pos))));
      return true;
    }
    if (name === 'page-break') {
      const row = tablePageBreakRow(context);
      const transaction = closeHistory(state.tr).setMeta('infinite-structural-command', true);
      dispatch(transaction.setNodeAttribute(model.rowPositions[row], 'pageBreakBefore', !model.pageBreaks[row]).scrollIntoView());
      return true;
    }
    if (name === 'align' || name === 'valign' || name === 'fill') {
      if (name === 'align' && !horizontalAlignments.includes(value)) return false;
      if (name === 'valign' && !verticalAlignments.includes(value)) return false;
      if (name === 'fill' && value !== null && !/^#[\da-f]{6}$/i.test(value)) return false;
      const transaction = closeHistory(state.tr).setMeta('infinite-structural-command', true);
      for (const cell of cells) {
        const cellNode = state.doc.nodeAt(cell.pos);
        if (cellNode.attrs[name] !== value) {
          transaction.setNodeMarkup(cell.pos, undefined, { ...cellNode.attrs, [name]: value });
        }
      }
      if (transaction.docChanged) dispatch(transaction.scrollIntoView());
      return transaction.docChanged;
    }
    const { rowIds, colIds } = selectedTableAxes(cells);
    const transaction = closeHistory(state.tr).setMeta('infinite-structural-command', true).setMeta('uiEvent', 'table');
    let focus = { r: cells[0].r, c: cells[0].c }, selectionCells = null, remove = name === 'delete-table';
    if (name === 'row-before' || name === 'row-after') {
      const at = name === 'row-before' ? rowIds[0] : rowIds.at(-1) + 1;
      insertRows(model, at);
      model.pageBreaks.splice(at, 0, false);
      model.rowHeightsMm.splice(at, 0, null);
      focus.r = at;
      selectionCells = model.cells.filter(item => item.r === at);
    } else if (name === 'col-before' || name === 'col-after') {
      const at = name === 'col-before' ? colIds[0] : colIds.at(-1) + 1; insertColumns(model, at); model.align.splice(at, 0, null); focus.c = at;
      selectionCells = model.cells.filter(item => item.c === at);
    } else if (name === 'delete-rows') {
      for (const row of [...rowIds].reverse()) {
        if (!deleteRows(model, row)) { remove = true; break; }
        model.pageBreaks.splice(row, 1);
        model.rowHeightsMm.splice(row, 1);
      }
    } else if (name === 'delete-cols') {
      for (const col of [...colIds].reverse()) { if (!deleteColumns(model, col)) { remove = true; break; } model.align.splice(col, 1); }
    } else if (name === 'clear') {
      const selected = state.selection instanceof TableSelection ? state.selection : new TableSelection(state.doc, pos, cells.map(item => item.pos));
      selected.replace(transaction);
      dispatch(transaction.scrollIntoView()); return true;
    } else if (name === 'merge') {
      const bounds = completeRectangle(model, cells);
      let content = Fragment.empty;
      for (const item of [...cells].sort((a, b) => a.r - b.r || a.c - b.c)) {
        if (item.content.childCount === 1 && item.content.firstChild.type === state.schema.nodes.paragraph
          && !item.content.firstChild.content.size) continue;
        content = content.append(item.content);
      }
      const first = model.cells.find(item => item.r === bounds.r0 && item.c === bounds.c0);
      mergeCells(model, bounds); first.content = content; focus = { r: first.r, c: first.c }; selectionCells = [first];
    } else if (name === 'split') {
      for (const item of [...cells]) splitCells(model, { r0: item.r, r1: item.r + item.rs - 1, c0: item.c, c1: item.c + item.cs - 1 });
    } else if (name === 'distribute') {
      model.widths = Array(model.cols).fill(100 / model.cols);
      if (model.widthsMm.length) model.widthsMm.fill(model.widthsMm.reduce((sum, width) => sum + width, 0) / model.cols);
      model.explicitWidths = true;
    }
    else if (name === 'resize') {
      if (!value || !Number.isInteger(value.boundary) || value.boundary < 0 || value.boundary >= model.cols - 1 || !Number.isFinite(value.delta)) return false;
      resizeColumns(model, value.boundary, value.delta);
      model.explicitWidths = true;
    } else if (name === 'header') {
      model.header = value ?? !model.header;
      for (const item of model.cells) if (item.r === 0) item.header = model.header;
    }
    else if (name === 'banded') model.banded = value ?? !model.banded;
    else if (name === 'borders') { if (!borderStyles.includes(value)) return false; model.borders = value; }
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
        transaction.setSelection(cellCaret(transaction.doc, item.pos));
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
    if (next) { dispatch?.(state.tr.setSelection(cellCaret(state.doc, next.pos)).scrollIntoView()); return true; }
    if (direction > 0) {
      return tableCommand('row-after')(state, dispatch && (transaction => {
        const updated = selectedTable({ doc: transaction.doc, selection: transaction.selection });
        const first = updated?.cells[0]; if (first) transaction.setSelection(cellCaret(transaction.doc, first.pos));
        dispatch(transaction);
      }));
    }
    return true;
  };
}
