import { noteLabel, noteReferencePattern } from "../../notes.js";
import { parseFragment } from 'parse5';
import { tablePageBreakAttribute } from '../../table_layout.js';
import { columnWidthsMm, sizeMm, sizePt, tableColumnStyles, validWidths, tableDOMAttrs } from './format.js';
import { readGridTable } from './grid.js';
import { collectGridNoteIds } from '../markdown/backend.js';

const voidTags = new Set(['br', 'hr', 'img', 'col', 'input']);
const discarded = new Set(['script', 'style', 'iframe', 'object', 'embed', 'template', 'svg', 'math', 'noscript', 'textarea']);
const literalNoteTags = new Set(['a', 'pre', 'code', 'sup', 'kbd', 'samp']);
const blocks = new Set(['p', 'div', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'blockquote', 'pre', 'hr', 'table']);
const children = node => node.childNodes || [];
const attrs = node => Object.fromEntries((node.attrs || []).map(({ name, value }) => [name, value]));
const text = node => node.nodeName === '#text' ? node.value : children(node).map(text).join('');
const alignments = ['left', 'center', 'right', 'justify'];
const asAlign = value => alignments.includes(value) ? value : null;
const integer = (value, max) => /^\d+$/.test(value) ? Math.max(1, Math.min(max, Number(value))) : 1;
const styleMap = value => Object.fromEntries((value || '').split(';').flatMap(declaration => {
  const colon = declaration.indexOf(':');
  return colon > 0 ? [[declaration.slice(0, colon).trim().toLowerCase(), declaration.slice(colon + 1).trim()]] : [];
}));

function safeUrl(value, image = false) {
  if (!value || /[\u0000-\u0020\u007f]/u.test(value)) return null;
  if (image && /^data:image\/(?:png|jpeg|gif|webp);base64,[a-z\d+/=]+$/i.test(value)) return value;
  const scheme = /^[a-z][a-z\d+.-]*:/i.exec(value)?.[0].toLowerCase();
  return !scheme || (image ? ['http:', 'https:'] : ['http:', 'https:', 'mailto:']).includes(scheme) ? value : null;
}

function parseTable(source, sourceLocations = false) {
  if (!/^\s*<table(?=[\s>])/i.test(source) || !/<\/table>\s*$/i.test(source)) return null;
  const template = parseFragment(source, { sourceCodeLocationInfo: sourceLocations });
  const elements = children(template).filter(node => node.nodeName !== '#comment' && (node.nodeName !== '#text' || node.value.trim()));
  return elements.length === 1 && elements[0].tagName === 'table' ? elements[0] : null;
}

function noteKey(value) {
  return value.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, '').replace(/[ \t\r\n]+/g, ' ')
    .toLowerCase().toUpperCase().toLowerCase();
}

export function tableNoteDefinitions(documentNode) {
  const definitions = new Map();
  const visit = node => {
    if (node.kind === 'footnote_definition') definitions.set(noteKey(node.identifier), node.identifier);
    if (node.kind === 'opaque_block' && node.syntax === 'html' && node.source.includes('data-footnote-definition')) {
      const ids = new Set();
      collectHtmlTableNoteIds(node.source, ids);
      for (const id of ids) definitions.set(id, id);
    }
    if (node.kind === 'opaque_block' && node.syntax === 'grid_table' && node.source.includes('[^')) {
      const grid = readGridTable(node.source);
      if (grid) {
        const identifiers = new Set();
        collectGridNoteIds(grid, identifiers);
        for (const identifier of identifiers) definitions.set(noteKey(identifier), identifier);
      }
    }
    for (const child of node.children ?? []) visit(child);
  };
  visit(documentNode);
  return definitions;
}

function noteDefinition(node) {
  if (node.tagName !== 'section') return null;
  const identifier = attrs(node)['data-footnote-definition'];
  if (!identifier) return null;
  const body = children(node).find(child => child.tagName === 'div' && attrs(child)['data-footnote-content'] === 'true');
  return body ? { identifier, body } : null;
}

export function collectHtmlTableNoteIds(source, output) {
  if (!source.includes('data-footnote-definition')) return;
  const table = parseTable(source);
  if (!table) return;
  const visit = node => {
    if (discarded.has(node.tagName)) return;
    const definition = noteDefinition(node);
    if (definition) output.add(noteKey(definition.identifier));
    children(node).forEach(visit);
  };
  visit(table);
}

function legacyTableNoteDefinitions(table, definitions) {
  if (attrs(table)['data-table-note-syntax'] === 'explicit') return null;
  let merged = definitions;
  const collect = node => {
    if (discarded.has(node.tagName)) return;
    const definition = noteDefinition(node);
    if (definition) {
      if (merged === definitions) merged = new Map(definitions);
      merged.set(noteKey(definition.identifier), definition.identifier);
    }
    for (const child of children(node)) collect(child);
  };
  collect(table);
  return merged;
}

function* legacyNoteReferences(value, definitions) {
  if (!definitions?.size || !value.includes('[^')) return;
  for (const match of value.matchAll(noteReferencePattern)) {
    if (value[match.index - 1] === '\\') continue;
    const identifier = definitions.get(noteKey(match[1]));
    if (identifier !== undefined) yield { identifier, from: match.index, to: match.index + match[0].length };
  }
}

function readInline(node, schema, definitions, marks = []) {
  const note = schema.nodes.footnote_reference;
  if (node.nodeName === '#text') {
    const result = [];
    let offset = 0;
    for (const { identifier, from, to } of legacyNoteReferences(node.value, definitions)) {
      if (from > offset) result.push(schema.text(node.value.slice(offset, from), marks));
      result.push(note.create({ identifier }, null, marks));
      offset = to;
    }
    if (offset < node.value.length) result.push(schema.text(node.value.slice(offset), marks));
    return result;
  }
  const tag = node.tagName;
  if (!tag || discarded.has(tag)) return [];
  const data = attrs(node), style = styleMap(data.style), types = schema.marks;
  const paragraph = schema.nodes;
  if (tag === 'br') return [paragraph.hard_break.create()];
  if (tag === 'img') {
    const src = safeUrl(data.src, true);
    return src ? [paragraph.image.create({ src, alt: data.alt ?? null, title: data.title ?? null }, null, marks)] : [];
  }
  if (tag === 'span' && data['data-math-inline'] === 'true') return [paragraph.math_inline.create({ value: data['data-math-source'] || '' }, null, marks)];
  if (tag === 'sup' && data['data-footnote-reference']) return [note.create({ identifier: data['data-footnote-reference'] }, null, marks)];
  if (tag === 'code' && data['data-opaque-inline'] === 'true') return [paragraph.opaque_inline.create({ source: text(node), kind: data['data-opaque-kind'] || 'unknown' })];
  const addMark = (type, attributes) => { if (type) marks = type.create(attributes).addToSet(marks); };
  if (tag === 'strong' || tag === 'b' || /^(bold|[5-9]\d{2})$/.test(style['font-weight'])) addMark(types.strong);
  if (tag === 'em' || tag === 'i' || style['font-style'] === 'italic') addMark(types.em);
  if (['s', 'del', 'strike'].includes(tag)) addMark(types.strike);
  if (tag === 'code') addMark(types.code);
  if (tag === 'a' && safeUrl(data.href)) addMark(types.link, { href: data.href, title: data.title ?? null });
  const family = style['font-family']?.replace(/^["']|["']$/g, '');
  if (/^[\p{L}\p{N} _.-]{1,100}$/u.test(family || '')) addMark(types.font_family, { value: family });
  const size = /^(\d+(?:\.\d+)?)(pt|px)$/.exec(style['font-size'] || '');
  if (size) {
    const value = +size[1] * (size[2] === 'px' ? .75 : 1);
    if (value >= 1 && value <= 512) addMark(types.font_size, { value: String(value) });
  }
  const allowLegacy = !literalNoteTags.has(tag);
  return children(node).flatMap(child => readInline(child, schema, allowLegacy ? definitions : null, marks));
}

function readBlocks(nodes, schema, definitions) {
  const output = [];
  const types = schema.nodes;
  let pending = [];
  const flush = () => {
    if (pending.some(node => !node.isText || node.text.trim())) output.push(types.paragraph.create(null, pending));
    pending = [];
  };
  for (const node of nodes) {
    const tag = node.tagName;
    const definition = noteDefinition(node);
    if (definition) {
      flush();
      output.push(types.footnote_definition.createAndFill(
        { identifier: definition.identifier }, readBlocks(children(definition.body), schema, definitions),
      ));
      continue;
    }
    if (!blocks.has(tag)) {
      for (const inline of readInline(node, schema, definitions)) pending.push(inline);
      continue;
    }
    flush();
    const data = attrs(node), style = styleMap(data.style);
    const format = { textAlign: asAlign(style['text-align'] || data.align), indent: Number(data['data-indent']) || 0 };
    const inside = () => readBlocks(children(node), schema, definitions);
    const inlines = () => children(node).flatMap(child => readInline(child, schema, definitions));
    let block;
    if (tag === 'table') block = readGrid(node, schema, definitions);
    else if (tag === 'div' && data['data-math-block'] === 'true') block = types.math_block.create({ value: data['data-math-source'] || '', meta: data['data-math-meta'] ?? null });
    else if (tag === 'div' && data['data-page-break'] === 'true') block = types.page_break.create();
    else if (tag === 'div' && children(node).some(child => blocks.has(child.tagName))) output.push(...inside());
    else if (tag === 'p' || tag === 'div') block = types.paragraph.create(format, inlines());
    else if (/^h[1-6]$/.test(tag)) block = types.heading.create({ ...format, level: +tag[1] }, inlines());
    else if (tag === 'blockquote') block = types.blockquote.createAndFill(null, inside());
    else if (tag === 'ul' || tag === 'ol') {
      const items = children(node).filter(child => child.tagName === 'li').map(child => {
        const item = attrs(child), content = readBlocks(children(child), schema, definitions);
        if (content[0]?.type !== types.paragraph) content.unshift(types.paragraph.create());
        return types.list_item.create({
          checked: item['data-task-checked'] === undefined ? null : item['data-task-checked'] === 'true',
          indent: Number(item['data-indent']) || 0,
          continuation: item['data-list-continuation'] === 'true',
        }, content);
      });
      if (items.length) block = tag === 'ol'
        ? types.ordered_list.create({ order: integer(data.start, Number.MAX_SAFE_INTEGER) }, items)
        : types.bullet_list.create(null, items);
    } else if (tag === 'pre') {
      const value = text(node);
      block = data['data-opaque-source'] === 'true'
        ? types.opaque_block.create({ source: value, kind: data['data-opaque-kind'] || 'html' }, value ? schema.text(value) : null)
        : types.code_block.create({ params: data['data-code-info'] || '' }, value ? schema.text(value) : null);
    } else if (tag === 'hr') block = types.horizontal_rule.create();
    if (block) output.push(block);
  }
  flush();
  return output;
}

function readGrid(table, schema, definitions) {
  const data = attrs(table), types = schema.nodes;
  if (data['data-table-note-syntax'] === 'explicit') definitions = null;
  const rows = children(table).flatMap(node => node.tagName === 'tr' ? [node]
    : ['thead', 'tbody', 'tfoot'].includes(node.tagName) ? children(node).filter(row => row.tagName === 'tr') : []);
  if (!rows.length) return null;
  const grid = rows.map(() => []);
  const covered = Symbol('covered');
  const header = data['data-table-header'] === 'true' || (data['data-table-header'] !== 'false'
    && children(rows[0]).some(cell => cell.tagName === 'th'));
  const align = data['data-column-align']?.split(',').map(asAlign) || [];
  const groupEnds = [];
  const pageBreaks = [];
  for (let i = rows.length - 1; i >= 0; i--) {
    groupEnds[i] = rows[i + 1]?.parentNode === rows[i].parentNode ? groupEnds[i + 1] : i + 1;
  }
  for (const [r, row] of rows.entries()) {
    pageBreaks[r] = r > 0 && !grid[r].includes(covered) && attrs(row)[tablePageBreakAttribute] === 'true';
    let column = 0;
    for (const element of children(row).filter(cell => ['td', 'th'].includes(cell.tagName))) {
      const attr = attrs(element);
      if (attr['data-table-covered'] === 'true') continue;
      const css = styleMap(attr.style), fill = css['background-color'] || attr.bgcolor;
      const groupRows = groupEnds[r] - r;
      const rowspan = attr.rowspan === '0' ? groupRows : integer(attr.rowspan, groupRows);
      const colspan = integer(attr.colspan, 1000);
      const vacant = c => Array.from({ length: colspan }, (_, offset) => !grid[r][c + offset]).every(Boolean);
      while (!vacant(column)) column++;
      if ((column + colspan) * rows.length > 100_000) return null;
      const type = element.tagName === 'th' ? types.table_header : types.table_cell;
      grid[r][column] = type.createAndFill({
        align: asAlign(css['text-align'] || attr.align) ?? align[column] ?? null,
        rowspan, colspan,
        valign: ['top', 'middle', 'bottom'].includes(css['vertical-align'] || attr.valign) ? css['vertical-align'] || attr.valign : 'top',
        fill: /^#[a-f\d]{6}$/i.test(fill || '') ? fill.toLowerCase() : null,
      }, readBlocks(children(element), schema, definitions));
      for (let dr = 0; dr < rowspan; dr++) for (let dc = 0; dc < colspan; dc++) {
        if (dr || dc) grid[r + dr][column + dc] = covered;
      }
      column += colspan;
    }
  }
  const count = grid.reduce((max, row) => Math.max(max, row.length), 0);
  if (!count) return null;
  const colgroups = children(table).filter(node => node.tagName === 'colgroup');
  const columns = colgroups.flatMap(group => children(group).filter(node => node.tagName === 'col').map(col => {
    const data = attrs(col), width = styleMap(data.style).width || data.width || '';
    return width;
  }));
  const widths = columns.map(width => /^\d+(?:\.\d+)?%$/.test(width) ? parseFloat(width) : NaN);
  const widthsMm = columns.map(width => /^\d+(?:\.\d+)?mm$/.test(width) ? parseFloat(width) : NaN);
  const borderWidth = styleMap(data.style)['--infinite-table-border-width'] || '';
  const borders = (data.class || '').split(/\s+/);
  return types.table.create({
    align: Array.from({ length: count }, (_, c) => align[c] ?? null), header,
    widths: widths.length === count && validWidths(widths) ? widths : [],
    widthsMm: columnWidthsMm(widthsMm, count),
    borderWidthPt: /^\d+(?:\.\d+)?pt$/.test(borderWidth) ? sizePt(parseFloat(borderWidth)) : null,
    borders: borders.includes('infinite-table-borders-none') ? 'none' : borders.includes('infinite-table-borders-outer') ? 'outer' : 'all',
    banded: borders.includes('infinite-table-banded'),
  }, grid.map((row, r) => {
    const height = styleMap(attrs(rows[r]).style).height || '';
    return types.table_row.create({ pageBreakBefore: pageBreaks[r], heightMm: height.endsWith('mm') ? sizeMm(parseFloat(height)) : null }, Array.from({ length: count }, (_, c) => {
    const item = row[c];
    if (item && item !== covered) return item;
    return types[r === 0 && header ? 'table_header' : 'table_cell'].createAndFill({
      covered: item === covered, align: align[c] ?? null,
    });
    }));
  }));
}

export function readHtmlTable(source, schema, definitions) {
  const table = parseTable(source);
  return table && readGrid(table, schema, legacyTableNoteDefinitions(table, definitions));
}

const pipeCellStyles = {
  'text-align': value => ['left', 'center', 'right', 'justify'].includes(value),
  'text-align-last': value => value === 'auto',
  'vertical-align': value => ['top', 'middle', 'bottom'].includes(value),
  'background-color': value => /^#[a-f\d]{6}$/i.test(value),
};
const pipeTagsWithoutAttrs = new Set(['p', 'br', 'strong', 'b', 'em', 'i', 'del', 's', 'strike', 'code', 'colgroup', 'thead', 'tbody']);
const isColor = pipeCellStyles['background-color'];

function supportsPipeMarkup(node) {
  if (node.nodeName === '#text') return true;
  const tag = node.tagName;
  if (!tag || node.namespaceURI !== 'http://www.w3.org/1999/xhtml') return false;
  // A missing explicit closing tag may be an intermediate source edit.
  if (node.sourceCodeLocation && !voidTags.has(tag) && !node.sourceCodeLocation.endTag) return false;

  const attr = attrs(node);
  switch (tag) {
    case 'table':
      if (!Object.entries(attr).every(([name, value]) => {
        if (name === 'class') return /^infinite-editor-table infinite-table-borders-(?:all|outer|none)(?: infinite-table-banded)?$/.test(value);
        if (name === 'data-table-header') return value === 'true' || value === 'false';
        if (name === 'data-column-align') return value.split(',').every(align => align === 'none' || asAlign(align));
        if (name === 'style') return value.split(';').every(part => /^(?:width:\d+(?:\.\d+)?mm|--infinite-table-border-width:\d+(?:\.\d+)?pt)$/.test(part));
        return name === 'data-table-note-syntax' && value === 'explicit';
      })) return false;
      break;
    case 'tr':
      if (node.attrs.some(({ name, value }) => name === 'style'
        ? !/^height:\d+(?:\.\d+)?mm$/.test(value) || !sizeMm(parseFloat(value.slice(7)))
        : name !== tablePageBreakAttribute || value !== 'true')) return false;
      break;
    case 'td':
    case 'th':
      if (!Object.entries(attr).every(([name, value]) => {
        if (name === 'align') return Boolean(asAlign(value));
        if (name === 'valign') return pipeCellStyles['vertical-align'](value);
        if (name === 'bgcolor') return isColor(value);
        if (name === 'rowspan' || name === 'colspan') return value === '1';
        return name === 'style' && value.split(';').every(part => {
          if (!part.trim()) return true;
          const colon = part.indexOf(':');
          return colon > 0 && Object.hasOwn(pipeCellStyles, part.slice(0, colon).trim())
            && pipeCellStyles[part.slice(0, colon).trim()](part.slice(colon + 1).trim());
        });
      })) return false;
      break;
    case 'col':
      if (!/^width:\d+(?:\.\d+)?(?:%|mm)$/.test(attr.style || '') || node.attrs.length !== 1) return false;
      break;
    case 'a':
      if (!safeUrl(attr.href) || node.attrs.some(({ name }) => name !== 'href' && name !== 'title')) return false;
      break;
    case 'img':
      if (!safeUrl(attr.src, true) || node.attrs.some(({ name }) => !['src', 'alt', 'title'].includes(name))) return false;
      break;
    case 'span':
      if (attr['data-math-inline'] !== 'true' || '$' + attr['data-math-source'] + '$' !== text(node)
        || node.attrs.some(({ name }) => !['class', 'data-math-inline', 'data-math-source'].includes(name))
        || (attr.class && attr.class !== 'math-inline')) return false;
      break;
    case 'sup':
      if (!attr['data-footnote-reference'] || node.attrs.some(({ name }) => !['class', 'data-footnote-reference'].includes(name))
        || (attr.class && attr.class !== 'footnote-reference')
        || (text(node) !== noteLabel(attr['data-footnote-reference'])
          && text(node) !== `[${attr['data-footnote-reference']}]`)) return false;
      break;
    default:
      if (!pipeTagsWithoutAttrs.has(tag) || node.attrs?.length) return false;
  }
  return children(node).every(supportsPipeMarkup);
}

export function readPipeCompatibleHtmlTable(source, schema, getNoteDefinitions) {
  const table = parseTable(source, true);
  if (!table || table.sourceCodeLocation.endOffset !== source.trimEnd().length || !supportsPipeMarkup(table)) return null;
  const node = readGrid(table, schema, null);
  if (!node || !canUsePipeTable(node)) return null;
  const colgroups = children(table).filter(child => child.tagName === 'colgroup');
  if (colgroups.length && (colgroups.length !== 1 || (node.attrs.widths.length || node.attrs.widthsMm.length) !== node.firstChild.childCount)) return null;
  if (attrs(table)['data-table-note-syntax'] !== 'explicit' && source.includes('[^')) {
    const definitions = getNoteDefinitions();
    if (definitions?.size) return readGrid(table, schema, definitions);
  }
  return node;
}

const escapeHtml = value => String(value).replace(/[&<>"\n\r]/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\n': '&#10;', '\r': '&#13;',
})[char]);
const openTag = (tag, attrs = {}) => `<${tag}${Object.entries(attrs).map(([key, value]) =>
  value === null || value === undefined ? '' : ` ${key}="${escapeHtml(value)}"`).join('')}>`;

function serializeSpec(spec, content) {
  if (spec === 0) return content;
  if (typeof spec === 'string') return escapeHtml(spec);
  const [tag, ...parts] = spec;
  const attrs = parts[0] && typeof parts[0] === 'object' && !Array.isArray(parts[0]) ? parts.shift() : {};
  return openTag(tag, attrs) + (voidTags.has(tag) ? '' : parts.map(child => serializeSpec(child, content)).join('') + `</${tag}>`);
}

function serializeNode(node) {
  let content = '';
  node.forEach(child => { content += serializeNode(child); });
  if (node.type.name === 'table') return serializeHtmlTable(node).replaceAll('\n', '');
  const body = node.isText ? escapeHtml(node.text) : serializeSpec(node.type.spec.toDOM(node), content);
  return node.marks.reduceRight((html, mark) => serializeSpec(mark.type.spec.toDOM(mark), html), body);
}

const compatibleTables = new WeakMap();
const compatibleHeaderRows = new WeakMap();
const compatibleBodyRows = new WeakMap();

function rowFitsPipeTable(row, header) {
  const cellName = header ? 'table_header' : 'table_cell';
  for (let c = 0; c < row.childCount; c++) {
    const cell = row.child(c);
    const { rowspan, colspan, covered } = cell.attrs;
    if (cell.type.name !== cellName || rowspan !== 1 || colspan !== 1 || covered
      || cell.childCount !== 1 || cell.firstChild.type.name !== 'paragraph'
      || cell.firstChild.attrs.textAlign || cell.firstChild.attrs.indent) return false;
  }
  return true;
}

export function canUsePipeTable(table) {
  const previous = compatibleTables.get(table);
  if (previous !== undefined) return previous;
  let compatible = true;
  for (let r = 0; r < table.childCount; r++) {
    const row = table.child(r);
    const header = r === 0 && table.attrs.header;
    const cache = header ? compatibleHeaderRows : compatibleBodyRows;
    let rowCompatible = cache.get(row);
    if (rowCompatible === undefined) {
      rowCompatible = rowFitsPipeTable(row, header);
      cache.set(row, rowCompatible);
    }
    if (!rowCompatible) {
      compatible = false;
      break;
    }
  }
  compatibleTables.set(table, compatible);
  return compatible;
}

export function serializeHtmlTable(node) {
  const lines = [openTag('table', { ...tableDOMAttrs(node), 'data-table-note-syntax': 'explicit' })];
  const columns = tableColumnStyles(node);
  if (columns.length) lines.push('<colgroup>' + columns.map(width => openTag('col', { style: `width:${width}` })).join('') + '</colgroup>');
  let headerRows = 0;
  if (node.attrs.header) {
    for (let index = 0; index < node.childCount; index++) {
      const row = node.child(index);
      if (row.attrs.pageBreakBefore || !Array.from({ length: row.childCount }, (_, c) => row.child(c)).every(cell => cell.type.name === 'table_header')) break;
      headerRows++;
    }
    for (let r = 0; r < headerRows; r++) node.child(r).forEach(cell => {
      if (r + cell.attrs.rowspan > headerRows) headerRows = 0;
    });
  }
  node.forEach((row, _offset, r) => {
    if (r === 0 && headerRows) lines.push('<thead>');
    if (r === headerRows) {
      if (r) lines.push('</thead>');
      lines.push('<tbody>');
    }
    let cells = '';
    row.forEach(cell => { if (!cell.attrs.covered) cells += serializeNode(cell); });
    const [, attributes] = row.type.spec.toDOM(row);
    lines.push(`${openTag('tr', attributes)}${cells}</tr>`);
  });
  lines.push(headerRows === node.childCount ? '</thead>' : '</tbody>', '</table>');
  return lines.join('\n');
}

export function tableTextRanges(source, definitions) {
  const root = parseTable(source, true);
  const result = [];
  if (!root) return result;
  const visit = (node, activeDefinitions) => {
    if (discarded.has(node.tagName)) return;
    const definition = noteDefinition(node);
    if (definition) {
      visit(definition.body, activeDefinitions);
      return;
    }
    const location = node.sourceCodeLocation;
    if (node.nodeName === '#text' && location) {
      const { startOffset, endOffset } = location;
      const sourceWidth = endOffset - startOffset;
      let offset = 0;
      const sourceOffset = index => startOffset + Math.round(index * sourceWidth / node.value.length);
      for (const { from, to } of legacyNoteReferences(node.value, activeDefinitions)) {
        if (from > offset) result.push({ value: node.value.slice(offset, from), from: sourceOffset(offset), to: sourceOffset(from) });
        result.push({ type: 'footnote_reference', from: sourceOffset(from), to: sourceOffset(to) });
        offset = to;
      }
      if (offset < node.value.length) result.push({ value: node.value.slice(offset), from: sourceOffset(offset), to: endOffset });
      return;
    }
    const data = attrs(node);
    const type = ({ br: 'hard_break', img: 'image', hr: 'horizontal_rule' })[node.tagName]
      || (data['data-math-inline'] === 'true' ? 'math_inline' : data['data-math-block'] === 'true' ? 'math_block' : null)
      || (data['data-footnote-reference'] ? 'footnote_reference' : null);
    if (type && location) {
      result.push({ type, from: location.startOffset, to: location.endOffset });
    } else if (node.tagName === 'p' && !children(node).length && location?.startTag) {
      result.push({ type: 'paragraph', from: location.startTag.endOffset, to: location.startTag.endOffset });
    } else {
      const allowLegacy = !literalNoteTags.has(node.tagName) && data['data-table-note-syntax'] !== 'explicit';
      for (const child of children(node)) visit(child, allowLegacy ? activeDefinitions : null);
    }
  };
  visit(root, legacyTableNoteDefinitions(root, definitions));
  return result;
}
