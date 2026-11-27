import { Fragment, Slice } from 'prosemirror-model';
import { Selection, SelectionRange, TextSelection } from 'prosemirror-state';
import { grid, normalizeRange, selectedCells } from './model.js';

export const isCell = node => node && ['table_cell', 'table_header'].includes(node.type.name);

export const cellCaret = (doc, pos, direction = 1) => {
  const cell = doc.nodeAt(pos);
  const inside = direction > 0 ? pos + 1 : pos + cell.nodeSize - 1;
  const $inside = doc.resolve(inside);
  const text = Selection.findFrom($inside, direction, true);
  return text && text.from > pos && text.to < pos + cell.nodeSize
    ? text : Selection.near($inside, direction);
};

function containingCell(position) {
  for (let depth = position.depth; depth > 0; depth--) {
    if (isCell(position.node(depth))) return position.before(depth);
  }
  return null;
}

export function limitCellTextSelection($anchor, $head) {
  const cell = containingCell($anchor);
  if (cell === null || containingCell($head) === cell) return null;
  const edge = cellCaret($anchor.doc, cell, $head.pos < $anchor.pos ? 1 : -1);
  return $anchor.parent.inlineContent && edge.$head.parent.inlineContent && containingCell(edge.$head) === cell
    ? new TextSelection($anchor, edge.$head)
    : Selection.near($anchor);
}

export function tableAt(doc, position) {
  if (position < 0 || position > doc.content.size) return null;
  const $pos = doc.resolve(position);
  for (let depth = $pos.depth; depth > 0; depth--) if ($pos.node(depth).type.name === 'table') return { node: $pos.node(depth), pos: $pos.before(depth) };
  const node = doc.nodeAt(position);
  return node?.type.name === 'table' ? { node, pos: position } : null;
}

export function readTable(node, pos = 0) {
  const result = { node, pos, rows: node.childCount, cols: node.firstChild?.childCount || 1, header: node.attrs.header !== false, widths: [], cells: [], ...node.attrs };
  result.widths = result.widths?.length === result.cols ? [...result.widths] : Array(result.cols).fill(100 / result.cols);
  result.align = Array.from({ length: result.cols }, (_, index) => node.attrs.align?.[index] ?? null);
  result.pageBreaks = [];
  result.rowHeightsMm = [];
  result.widthsMm = [...node.attrs.widthsMm];
  if (result.widthsMm.length) {
    const total = result.widthsMm.reduce((sum, width) => sum + width, 0);
    result.widths = result.widthsMm.map(width => width / total * 100);
  }
  result.rowPositions = [];
  let rowPos = pos + 1;
  node.forEach((row, _offset, r) => {
    result.pageBreaks.push(row.attrs.pageBreakBefore);
    result.rowHeightsMm.push(row.attrs.heightMm);
    result.rowPositions.push(rowPos);
    let cellPos = rowPos + 1;
    row.forEach((item, _offset, c) => {
      if (!item.attrs.covered) result.cells.push({ id: `${r}:${c}`, r, c, rs: item.attrs.rowspan || 1, cs: item.attrs.colspan || 1, text: item.textContent, content: item.content, header: item.type.name === 'table_header', align: item.attrs.align, fill: item.attrs.fill, valign: item.attrs.valign, pos: cellPos });
      cellPos += item.nodeSize;
    });
    rowPos += row.nodeSize;
  });
  result.customHeaders = result.cells.some(cell => cell.header !== (cell.r === 0 && result.header));
  result.explicitWidths = Boolean(node.attrs.widths.length);
  return result;
}

export function writeTable(schema, model) {
  const slots = grid(model), rows = [];
  for (let r = 0; r < model.rows; r++) {
    const cells = [];
    for (let c = 0; c < model.cols; c++) {
      const item = slots[r][c], covered = item.r !== r || item.c !== c;
      const header = covered || !model.customHeaders ? r === 0 && model.header : item.header;
      const type = schema.nodes[header ? 'table_header' : 'table_cell'];
      cells.push(type.createAndFill({ align: (covered ? null : item.align) ?? model.align?.[c] ?? null, rowspan: covered ? 1 : item.rs, colspan: covered ? 1 : item.cs, covered, fill: covered ? null : item.fill || null, valign: covered ? 'top' : item.valign || 'top' }, covered ? null : item.content || null));
    }
    rows.push(schema.nodes.table_row.create({ pageBreakBefore: r > 0 && model.pageBreaks[r] === true, heightMm: model.rowHeightsMm?.[r] ?? null }, cells));
  }
  return schema.nodes.table.create({ ...model.node?.attrs, align: Array.from({ length: model.cols }, (_, index) => model.align?.[index] ?? null), header: model.header, widths: model.explicitWidths ? model.widths : [], widthsMm: model.widthsMm || [], borders: model.borders || 'all', banded: !!model.banded }, rows);
}

// Imported or manually edited GFM may have short rows or invalid span hints.
// Keep authored content visible and repair only the table structure.
export function normalizeTable(node) {
  const schema = node.type.schema;
  const cols = Math.max(node.attrs.align?.length || 1, ...Array.from({ length: node.childCount }, (_, index) => node.child(index).childCount));
  let changed = false;
  const rows = [];
  node.forEach((row, _offset, r) => {
    const cells = [];
    for (let c = 0; c < cols; c++) {
      const old = c < row.childCount ? row.child(c) : null;
      cells.push(old || schema.nodes[r === 0 && node.attrs.header !== false ? 'table_header' : 'table_cell'].createAndFill({ align: node.attrs.align?.[c] ?? null }));
      if (!old) changed = true;
    }
    rows.push(schema.nodes.table_row.create(row.attrs, cells));
  });
  let result = changed ? node.type.create(node.attrs, rows) : node;
  let valid = true;
  try {
    const slots = grid(readTable(result));
    result.forEach((row, _offset, r) => row.forEach((cell, _offset, c) => {
      const owner = slots[r]?.[c];
      const empty = cell.childCount === 1 && cell.firstChild.type === schema.nodes.paragraph && !cell.firstChild.content.size;
      if (!owner || cell.attrs.covered !== (owner.r !== r || owner.c !== c) || cell.attrs.covered && !empty) valid = false;
    }));
  } catch { valid = false; }
  if (!valid) result = result.type.create(result.attrs, rows.map(row => row.type.create(row.attrs, Array.from({ length: row.childCount }, (_, index) => {
    const cell = row.child(index); return cell.type.create({ ...cell.attrs, rowspan: 1, colspan: 1, covered: false }, cell.content);
  }))));
  const widths = result.attrs.widths.length === cols ? result.attrs.widths : [];
  const widthsMm = result.attrs.widthsMm.length === cols ? result.attrs.widthsMm : [];
  if (widths.length !== result.attrs.widths.length || widthsMm.length !== result.attrs.widthsMm.length) {
    result = result.type.create({ ...result.attrs, widths, widthsMm }, result.content);
  }
  return result;
}

export function selectedTable(state) {
  const context = tableAt(state.doc, state.selection instanceof TableSelection ? state.selection.tablePos : state.selection.from);
  if (!context) return null;
  const model = readTable(context.node, context.pos);
  const cells = state.selection instanceof TableSelection
    ? model.cells.filter(item => state.selection.cells.includes(item.pos))
    : model.cells.filter(item => state.selection.empty ? state.selection.from >= item.pos && state.selection.from < item.pos + state.doc.nodeAt(item.pos).nodeSize : item.pos < state.selection.to && item.pos + state.doc.nodeAt(item.pos).nodeSize > state.selection.from);
  return { ...context, model, cells, topLevel: state.doc.resolve(context.pos).depth === 0 };
}

export function rectangle(model, a, b = a) { return selectedCells(model, normalizeRange(model, a, b)); }
export function completeRectangle(model, cells) {
  if (!cells.length) return null;
  const range = normalizeRange(model, { r: Math.min(...cells.map(item => item.r)), c: Math.min(...cells.map(item => item.c)) }, { r: Math.max(...cells.map(item => item.r + item.rs - 1)), c: Math.max(...cells.map(item => item.c + item.cs - 1)) });
  const ids = new Set(cells.map(item => item.id));
  return selectedCells(model, range).every(item => ids.has(item.id)) ? range : null;
}

export class TableSelection extends Selection {
  constructor(doc, tablePos, cells, anchor = cells[0]) {
    cells = [...new Set(cells)].sort((a, b) => a - b).filter(pos => isCell(doc.nodeAt(pos)) && !doc.nodeAt(pos).attrs.covered && tableAt(doc, pos + 1)?.pos === tablePos);
    if (!cells.length) throw new RangeError('Table selection requires a cell');
    const ranges = cells.map(pos => new SelectionRange(doc.resolve(pos + 1), doc.resolve(pos + doc.nodeAt(pos).nodeSize - 1)));
    // The logical cell ranges own copy and editing. Keep the native caret in
    // one cell so the browser cannot select the text between those ranges.
    const caret = cellCaret(doc, cells.at(-1), -1).$to;
    super(caret, caret, ranges);
    this.tablePos = tablePos; this.cells = cells; this.anchorCell = cells.includes(anchor) ? anchor : cells[0]; this.visible = false;
  }
  get empty() { return false; }
  map(doc, mapping) {
    try { return new TableSelection(doc, mapping.map(this.tablePos, 1), this.cells.map(pos => mapping.map(pos, 1)), mapping.map(this.anchorCell, 1)); }
    catch { return Selection.near(doc.resolve(Math.min(doc.content.size, mapping.map(this.head)))); }
  }
  eq(other) { return other instanceof TableSelection && other.tablePos === this.tablePos && other.anchorCell === this.anchorCell && this.cells.join(',') === other.cells.join(','); }
  toJSON() { return { type: 'infinite-table', tablePos: this.tablePos, cells: this.cells, anchorCell: this.anchorCell }; }
  static fromJSON(doc, json) { return new TableSelection(doc, json.tablePos, json.cells, json.anchorCell); }
  forEachCell(callback) { for (const pos of this.cells) callback(this.$anchor.doc.nodeAt(pos), pos); }
  replace(transaction, content = Slice.empty) {
    if (content.size) return super.replace(transaction, content);
    for (const pos of [...this.cells].reverse()) {
      const node = transaction.doc.nodeAt(pos);
      transaction.replaceWith(pos + 1, pos + node.nodeSize - 1, node.type.schema.nodes.paragraph.create());
    }
    transaction.setSelection(this.map(transaction.doc, transaction.mapping));
  }
  getBookmark() {
    const make = (tablePos, cells, anchor) => ({
      map: mapping => make(mapping.map(tablePos, 1), cells.map(pos => mapping.map(pos, 1)), mapping.map(anchor, 1)),
      resolve: doc => { try { return new TableSelection(doc, tablePos, cells, anchor); } catch { return TextSelection.near(doc.resolve(Math.min(doc.content.size, tablePos))); } },
    });
    return make(this.tablePos, this.cells, this.anchorCell);
  }
  content() {
    const context = selectedTable({ doc: this.$anchor.doc, selection: this });
    const { model, cells } = context;
    const selected = new Set(cells.map(item => item.pos));
    // Copy as a full rectangular table; unselected gaps stay empty.
    const rs = cells.flatMap(item => [item.r, item.r + item.rs - 1]), cs = cells.flatMap(item => [item.c, item.c + item.cs - 1]);
    const r0 = Math.min(...rs), c0 = Math.min(...cs), rows = Math.max(...rs) - r0 + 1, cols = Math.max(...cs) - c0 + 1;
    const copy = { ...model, rows, cols, pageBreaks: model.pageBreaks.slice(r0, r0 + rows), rowHeightsMm: model.rowHeightsMm.slice(r0, r0 + rows), header: r0 === 0 && model.header, widths: Array(cols).fill(100 / cols), widthsMm: model.widthsMm.slice(c0, c0 + cols), cells: [] };
    const slots = grid(model);
    for (let r = r0; r < r0 + rows; r++) for (let c = c0; c < c0 + cols; c++) {
      const item = slots[r][c];
      if (selected.has(item.pos)) {
        if (item.r === r && item.c === c) copy.cells.push({ ...item, r: r - r0, c: c - c0 });
      } else copy.cells.push({ r: r - r0, c: c - c0, rs: 1, cs: 1, content: Fragment.empty });
    }
    return this.$anchor.doc.type.schema.topNodeType.create(null, writeTable(this.$anchor.doc.type.schema, copy)).slice(0);
  }
}
Selection.jsonID('infinite-table', TableSelection);

export function setCellSelection(view, model, cells, anchor = cells[0]?.pos) {
  if (!cells.length) {
    const { doc, selection } = view.state;
    const caret = selection instanceof TableSelection ? cellCaret(doc, selection.anchorCell) : TextSelection.near(selection.$anchor);
    view.dispatch(view.state.tr.setSelection(caret));
    return;
  }
  view.dispatch(view.state.tr.setSelection(new TableSelection(view.state.doc, model.pos, cells.map(item => item.pos), anchor)));
  view.focus();
}
