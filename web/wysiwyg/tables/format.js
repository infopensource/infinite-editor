import { tablePageBreakAttribute } from '../../table_layout.js';

export const TABLE_META = /^<!-- infinite-editor:table=([01]);(all|outer|none);([01]);([\d.,]*)(?:;([\d.,]*);([\d.]*))? -->$/;
export const CELL_META = /^<!-- infinite-editor:cell=(\d{1,3});(\d{1,2});([01]);(top|middle|bottom);(none|#[\da-fA-F]{6}) -->$/;
export const ROW_PAGE_BREAK = '<!-- infinite-editor:row-page-break=1 -->';
const ROW_HEIGHT = /^<!-- infinite-editor:row-height-mm=([\d.]+) -->$/;
export const isTableMetadata = source => source === ROW_PAGE_BREAK || ROW_HEIGHT.test(source) || TABLE_META.test(source) || CELL_META.test(source);

export function tableFormatMarker({ header, borders = 'all', banded = false, widths = [], widthsMm = [], borderWidthPt = null }) {
  if (header && borders === 'all' && !banded && !widths.length && !widthsMm.length && borderWidthPt === null) return '';
  const dimensions = widthsMm.length || borderWidthPt !== null ? `;${widthsMm.join(',')};${borderWidthPt ?? ''}` : '';
  return `<!-- infinite-editor:table=${Number(header)};${borders};${Number(banded)};${widths.join(',')}${dimensions} -->`;
}

export function cellFormatMarker({ fill, valign }) {
  if (!fill && valign === 'top') return '';
  return `<!-- infinite-editor:cell=1;1;0;${valign};${fill || 'none'} -->`;
}
export const validWidths = widths => widths.length > 0 && widths.length <= 20 && widths.every(value => Number.isFinite(value) && value > 0) && Math.abs(widths.reduce((a, b) => a + b, 0) - 100) < .1;
export const sizeMm = value => Number.isFinite(value) && value >= 0.1 && value <= 1000 ? value : null;
export const sizePt = value => Number.isFinite(value) && value >= 0.1 && value <= 20 ? value : null;
export const columnWidthsMm = (widths, count) => Array.isArray(widths) && widths.length === count && widths.length && widths.every(sizeMm) ? widths : [];

export function readTableMetadata(children) {
  children = [...children];
  let table = null, cell = {}, pageBreakBefore = false, heightMm = null;
  while (children.at(-1)?.kind === 'opaque_inline') {
    const source = children.at(-1).source;
    const tableMatch = TABLE_META.exec(source), cellMatch = CELL_META.exec(source), heightMatch = ROW_HEIGHT.exec(source);
    if (source === ROW_PAGE_BREAK) {
      pageBreakBefore = true;
    } else if (heightMatch && sizeMm(Number(heightMatch[1]))) {
      heightMm = Number(heightMatch[1]);
    } else if (tableMatch) {
      const widths = tableMatch[4] ? tableMatch[4].split(',').map(Number) : [];
      if (widths.length && !validWidths(widths)) break;
      const widthsMm = tableMatch[5] ? tableMatch[5].split(',').map(Number) : [];
      const borderWidthPt = tableMatch[6] ? sizePt(Number(tableMatch[6])) : null;
      table = { header: tableMatch[1] === '1', borders: tableMatch[2], banded: tableMatch[3] === '1', widths, widthsMm: columnWidthsMm(widthsMm, widthsMm.length), borderWidthPt };
    } else if (cellMatch) {
      const rowspan = +cellMatch[1], colspan = +cellMatch[2];
      if (!rowspan || rowspan > 100 || !colspan || colspan > 20) break;
      cell = { rowspan, colspan, covered: cellMatch[3] === '1', valign: cellMatch[4], fill: cellMatch[5] === 'none' ? null : cellMatch[5] };
    } else break;
    children.pop();
  }
  return { children, table, cell, pageBreakBefore, heightMm };
}

export function tableDOMAttrs(node) {
  const widths = node.attrs.widthsMm;
  const styles = [];
  if (widths.length) styles.push(`width:${widths.reduce((sum, width) => sum + width, 0)}mm`);
  if (node.attrs.borderWidthPt) styles.push(`--infinite-table-border-width:${node.attrs.borderWidthPt}pt`);
  return { class: `infinite-editor-table infinite-table-borders-${node.attrs.borders || 'all'}${node.attrs.banded ? ' infinite-table-banded' : ''}`, 'data-table-header': String(node.attrs.header !== false), ...(node.attrs.align?.length ? { 'data-column-align': node.attrs.align.map(value => value || 'none').join(',') } : {}), ...(styles.length ? { style: styles.join(';') } : {}) };
}
export const tableColumnStyles = node => node.attrs.widthsMm.length
  ? node.attrs.widthsMm.map(width => `${width}mm`) : node.attrs.widths.map(width => `${width}%`);
export const rowDOMAttrs = node => ({
  ...(node.attrs.pageBreakBefore ? { [tablePageBreakAttribute]: 'true' } : {}),
  ...(node.attrs.heightMm ? { style: `height:${node.attrs.heightMm}mm` } : {}),
});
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
  const columns = [...element.querySelectorAll(':scope > colgroup > col')].map(column => column.style.width);
  const widths = columns.map(value => value.endsWith('%') ? parseFloat(value) : NaN);
  const widthsMm = columns.map(value => value.endsWith('mm') ? parseFloat(value) : NaN);
  const align = element.dataset.columnAlign?.split(',').map(value => ['left', 'center', 'right', 'justify'].includes(value) ? value : null) || [];
  return { align, header: element.dataset.tableHeader !== 'false', widths: validWidths(widths) ? widths : [], widthsMm: columnWidthsMm(widthsMm, columns.length), borderWidthPt: sizePt(parseFloat(element.style.getPropertyValue('--infinite-table-border-width'))), borders: element.classList.contains('infinite-table-borders-none') ? 'none' : element.classList.contains('infinite-table-borders-outer') ? 'outer' : 'all', banded: element.classList.contains('infinite-table-banded') };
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
    if (attrs.style) this.dom.setAttribute('style', attrs.style);
    else this.dom.removeAttribute('style');
    const count = node.firstChild?.childCount || 1;
    while (this.columns.childElementCount > count) this.columns.lastChild.remove();
    while (this.columns.childElementCount < count) this.columns.append(document.createElement('col'));
    const widths = tableColumnStyles(node);
    [...this.columns.children].forEach((column, index) => { column.style.width = widths[index] || `${100 / count}%`; });
    return true;
  }
  ignoreMutation(mutation) { return mutation.type !== 'selection' && (mutation.target === this.dom || this.columns.contains(mutation.target)); }
}
