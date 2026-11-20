export const TABLE_META = /^<!-- infinite-editor:table=([01]);(all|outer|none);([01]);([\d.,]*) -->$/;
export const CELL_META = /^<!-- infinite-editor:cell=(\d{1,3});(\d{1,2});([01]);(top|middle|bottom);(none|#[\da-fA-F]{6}) -->$/;
export const ROW_PAGE_BREAK = '<!-- infinite-editor:row-page-break=1 -->';
export const isTableMetadata = source => source === ROW_PAGE_BREAK || TABLE_META.test(source) || CELL_META.test(source);

export function tableFormatMarker({ header, borders = 'all', banded = false, widths = [] }) {
  if (header && borders === 'all' && !banded && !widths.length) return '';
  return `<!-- infinite-editor:table=${Number(header)};${borders};${Number(banded)};${widths.join(',')} -->`;
}

export function cellFormatMarker({ fill, valign }) {
  if (!fill && valign === 'top') return '';
  return `<!-- infinite-editor:cell=1;1;0;${valign};${fill || 'none'} -->`;
}
export const validWidths = widths => widths.length > 0 && widths.length <= 20 && widths.every(value => Number.isFinite(value) && value > 0) && Math.abs(widths.reduce((a, b) => a + b, 0) - 100) < .1;

export function readTableMetadata(children) {
  children = [...children];
  let table = null, cell = {}, pageBreakBefore = false;
  while (children.at(-1)?.kind === 'opaque_inline') {
    const source = children.at(-1).source;
    const tableMatch = TABLE_META.exec(source), cellMatch = CELL_META.exec(source);
    if (source === ROW_PAGE_BREAK) {
      pageBreakBefore = true;
    } else if (tableMatch) {
      const widths = tableMatch[4] ? tableMatch[4].split(',').map(Number) : [];
      if (widths.length && !validWidths(widths)) break;
      table = { header: tableMatch[1] === '1', borders: tableMatch[2], banded: tableMatch[3] === '1', widths };
    } else if (cellMatch) {
      const rowspan = +cellMatch[1], colspan = +cellMatch[2];
      if (!rowspan || rowspan > 100 || !colspan || colspan > 20) break;
      cell = { rowspan, colspan, covered: cellMatch[3] === '1', valign: cellMatch[4], fill: cellMatch[5] === 'none' ? null : cellMatch[5] };
    } else break;
    children.pop();
  }
  return { children, table, cell, pageBreakBefore };
}

export function tableDOMAttrs(node) {
  return { class: `infinite-editor-table infinite-table-borders-${node.attrs.borders || 'all'}${node.attrs.banded ? ' infinite-table-banded' : ''}`, 'data-table-header': String(node.attrs.header !== false), ...(node.attrs.align?.length ? { 'data-column-align': node.attrs.align.map(value => value || 'none').join(',') } : {}) };
}
export function cellDOMAttrs(node) {
  const attrs = node.attrs, style = [];
  if (attrs.align) style.push(`text-align:${attrs.align};text-align-last:auto`);
  if (attrs.fill) style.push(`background-color:${attrs.fill}`);
  if (attrs.valign && attrs.valign !== 'top') style.push(`vertical-align:${attrs.valign}`);
  if (attrs.covered) style.push('display:none');
  return { ...(style.length ? { style: style.join(';') } : {}), ...(attrs.rowspan > 1 ? { rowspan: attrs.rowspan } : {}), ...(attrs.colspan > 1 ? { colspan: attrs.colspan } : {}), ...(attrs.covered ? { 'data-table-covered': 'true' } : {}) };
}

export function readDOMCell(element) {
  const align = element.style.textAlign || element.getAttribute('align');
  const color = element.style.backgroundColor;
  const rgb = /^rgb\((\d+),\s*(\d+),\s*(\d+)\)$/.exec(color);
  const fill = /^#[\da-fA-F]{6}$/.test(color) ? color : rgb ? '#' + rgb.slice(1).map(value => Math.min(255, +value).toString(16).padStart(2, '0')).join('') : null;
  return { align: ['left', 'center', 'right', 'justify'].includes(align) ? align : null, rowspan: Math.max(1, element.rowSpan), colspan: Math.max(1, element.colSpan), covered: element.dataset.tableCovered === 'true', valign: ['top', 'middle', 'bottom'].includes(element.style.verticalAlign) ? element.style.verticalAlign : 'top', fill };
}
export function readDOMTable(element) {
  const widths = [...element.querySelectorAll(':scope > colgroup > col')].map(column => parseFloat(column.style.width));
  const align = element.dataset.columnAlign?.split(',').map(value => ['left', 'center', 'right', 'justify'].includes(value) ? value : null) || [];
  return { align, header: element.dataset.tableHeader !== 'false', widths: validWidths(widths) ? widths : [], borders: element.classList.contains('infinite-table-borders-none') ? 'none' : element.classList.contains('infinite-table-borders-outer') ? 'outer' : 'all', banded: element.classList.contains('infinite-table-banded') };
}

export class TableNodeView {
  constructor(node) {
    this.dom = document.createElement('table');
    this.columns = document.createElement('colgroup');
    this.contentDOM = document.createElement('tbody');
    this.dom.append(this.columns, this.contentDOM);
    this.update(node);
  }
  update(node) {
    if (node.type.name !== 'table') return false;
    const attrs = tableDOMAttrs(node);
    this.dom.className = attrs.class;
    this.dom.dataset.tableHeader = attrs['data-table-header'];
    const count = node.firstChild?.childCount || 1;
    while (this.columns.childElementCount > count) this.columns.lastChild.remove();
    while (this.columns.childElementCount < count) this.columns.append(document.createElement('col'));
    [...this.columns.children].forEach((column, index) => { column.style.width = `${node.attrs.widths?.[index] || 100 / count}%`; });
    return true;
  }
  ignoreMutation(mutation) { return mutation.type !== 'selection' && (mutation.target === this.dom || this.columns.contains(mutation.target)); }
}
