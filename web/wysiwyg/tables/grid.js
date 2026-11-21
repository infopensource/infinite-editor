import { columnWidthsMm, sizeMm, sizePt } from './format.js';

const metadataPrefix = '<!-- infinite-editor:grid=';
const metadataSuffix = ' -->';
const limit = 100_000;
const combining = /^\p{M}$/u;
const ascii = /^[\x00-\x7f]*$/;
const borderPart = /^\+(:?)(-+|=+)(:?)\+/;
const alignments = new Set(['left', 'center', 'right', 'justify']);
const valignments = new Set(['top', 'middle', 'bottom']);
const colors = /^#[a-f\d]{6}$/i;
// Stored only inside folded fields when a literal joint would be ambiguous.
const jointEscapes = { '|': '␛p', '+': '␛j', '␛': '␛e' };
const decodedJoints = { p: '|', j: '+', e: '␛' };

export const startsGrid = line => /^ {0,3}\+(?::?(?:-+|=+):?\+)+(?:\s|$)/.test(line);
export const gridLine = line => /^[+|].*[+|]$/.test(line.trimEnd());

function charWidth(value) {
  if (combining.test(value) || value === '\u200d') return 0;
  const n = value.codePointAt(0);
  return (n >= 0x1100 && n <= 0x115f) || (n >= 0x2e80 && n <= 0xa4cf)
    || (n >= 0xac00 && n <= 0xd7a3) || (n >= 0xf900 && n <= 0xfaff)
    || (n >= 0xfe10 && n <= 0xfe6f) || (n >= 0xff01 && n <= 0xff60)
    || (n >= 0xffe0 && n <= 0xffe6) || (n >= 0x1f000 && n <= 0x1faff)
    || (n >= 0x20000 && n <= 0x3fffd) ? 2 : 1;
}

function columnsOf(line) {
  if (ascii.test(line)) return line;
  const columns = [];
  for (const value of line) {
    const width = charWidth(value);
    if (width === 0 && columns.length) {
      const last = columns.length - (columns.at(-1) === '' ? 2 : 1);
      columns[last] += value;
    } else {
      columns.push(value);
      if (width === 2) columns.push('');
    }
  }
  return columns;
}

const slice = (line, from, to) => typeof line === 'string' ? line.slice(from, to) : line.slice(from, to).join('');
function displayWidth(value) {
  if (ascii.test(value)) return value.length;
  let width = 0;
  for (const char of value) width += charWidth(char);
  return width;
}

function partsOfBorder(line) {
  const parts = [];
  for (let from = 0; from < line.length - 1; from++) {
    if (line[from] !== '+') continue;
    let end = from + 1;
    while (line[end] === ':' || line[end] === '-' || line[end] === '=') end++;
    if (line[end] !== '+') continue;
    const match = borderPart.exec(slice(line, from, end + 1));
    if (!match) continue;
    const [, left, rule, right] = match;
    parts.push({
      from, to: end, header: rule[0] === '=',
      align: left ? right ? 'center' : 'left' : right ? 'right' : null,
    });
    from = end - 1;
  }
  return parts;
}

function readOpening(line) {
  const index = line.indexOf(' ' + metadataPrefix);
  if (index < 0) return { line, metadata: {} };
  if (!line.endsWith(metadataSuffix)) return null;
  try {
    const metadata = JSON.parse(line.slice(index + metadataPrefix.length + 1, -metadataSuffix.length));
    return metadata && typeof metadata === 'object' && !Array.isArray(metadata)
      ? { line: line.slice(0, index), metadata } : null;
  } catch {
    return null;
  }
}

const field = (line, from, to) => slice(line, from + 1, to).replace(/^ /, '').replace(/ +$/, '');

function unfold(lines, folded, ranges) {
  if (!folded && !ranges) return lines.join('\n');
  let result = '';
  let value = '';
  let separates = false;
  for (const [index, entry] of lines.entries()) {
    let line = entry;
    const marker = folded && (line.endsWith('↪') || line.endsWith('↵')) ? line.at(-1) : '';
    if (marker) line = line.slice(0, -1);
    if (separates) { result += '\n'; separates = false; }
    const decoded = folded ? line.replace(/↪↪/g, '↪').replace(/↵↵/g, '↵').replace(/␛([pje])/g, (_, joint) => decodedJoints[joint]) : line;
    if (ranges) Object.assign(ranges[index], { start: result.length + value.length, length: decoded.length, rawLength: line.length });
    value += decoded;
    if (marker !== '↪') {
      result += value;
      value = '';
      separates = true;
    }
  }
  return result + value;
}

function layoutAttrs(metadata, columnCount, headerRows, separators, stops) {
  const rule = headerRows ? separators[headerRows]?.parts : separators[0].parts;
  const align = Array.from({ length: columnCount }, (_, c) => {
    if (Array.isArray(metadata.align) && metadata.align.length === columnCount) {
      return alignments.has(metadata.align[c]) ? metadata.align[c] : null;
    }
    return rule?.find(part => part.from === stops[c] && part.to === stops[c + 1])?.align ?? null;
  });
  const widths = Array.isArray(metadata.widths) && metadata.widths.length === columnCount
    && metadata.widths.every(value => Number.isFinite(value) && value > 0)
    && Math.abs(metadata.widths.reduce((sum, width) => sum + width, 0) - 100) < 0.1 ? metadata.widths : [];
  return {
    align, widths, widthsMm: columnWidthsMm(metadata.widthsMm, columnCount), borderWidthPt: sizePt(metadata.borderWidthPt),
    header: typeof metadata.header === 'boolean' ? metadata.header : headerRows > 0,
    borders: ['none', 'outer'].includes(metadata.borders) ? metadata.borders : 'all',
    banded: metadata.banded === true,
  };
}

// Grid lines are parsed by their display columns. Each row band refers to the
// same physical cells on either side of a partial separator.
export function readGridTable(source, withRanges = false) {
  const raw = source.replace(/\r\n?/g, '\n').split('\n');
  const opening = readOpening(raw[0]?.trim() ?? '');
  if (!opening || !/^\+(?::?[-=]+:?\+)+$/.test(opening.line)) return null;
  const { metadata } = opening;
  raw[0] = opening.line;
  const lines = raw.map(line => columnsOf(line.trimEnd().trimStart()));
  const width = lines[0].length;
  if (lines.length < 3 || lines.at(-1)[0] !== '+'
    || lines.some(line => line.length !== width || !['+', '|'].includes(line[0]) || !['+', '|'].includes(line[width - 1]))) return null;

  const separators = [];
  const boundaries = new Set([0, width - 1]);
  const emptyRules = new Set(Array.isArray(metadata.emptyRules) ? metadata.emptyRules : []);
  for (const line of lines) {
    if (line[0] !== '+' && line[width - 1] !== '+') continue;
    for (const part of partsOfBorder(line)) { boundaries.add(part.from); boundaries.add(part.to); }
  }
  for (const [index, line] of lines.entries()) {
    let parts = partsOfBorder(line);
    if (line[0] === '|' && line[width - 1] === '|') {
      parts = parts.filter(part => boundaries.has(part.from) && boundaries.has(part.to));
    }
    if (!parts.length && !emptyRules.has(index)) continue;
    separators.push({ index, parts });
  }
  if (separators[0]?.index !== 0 || separators.at(-1)?.index !== lines.length - 1) return null;
  const stops = [...boundaries].sort((a, b) => a - b);
  const columnCount = stops.length - 1;
  const rowCount = separators.length - 1;
  if (rowCount * columnCount > limit) return null;
  const borderByColumn = separators.map(({ parts }) => {
    let index = 0;
    return stops.slice(0, -1).map((from, c) => {
      while (parts[index]?.to <= from) index++;
      const part = parts[index];
      return part && part.from <= from && part.to >= stops[c + 1] ? part : null;
    });
  });
  if (!borderByColumn[0].every(Boolean) || !borderByColumn.at(-1).every(Boolean)) return null;
  const headerRows = borderByColumn.findIndex((rule, index) => index > 0 && rule.every(part => part?.header));
  const attrs = layoutAttrs(metadata, columnCount, headerRows, separators, stops);
  const pageBreaks = new Set(Array.isArray(metadata.pageBreaks) ? metadata.pageBreaks : []);
  const overrides = new Map();
  if (Array.isArray(metadata.cells)) for (const entry of metadata.cells) {
    if (Array.isArray(entry) && Number.isInteger(entry[0]) && Number.isInteger(entry[1])) {
      overrides.set(entry[0] * columnCount + entry[1], entry);
    }
  }
  const rows = [];
  let prior = [];
  for (let r = 0; r < rowCount; r++) {
    const first = separators[r].index + 1, end = separators[r + 1].index;
    if (first === end) return null;
    const rowLines = lines.slice(first, end);
    if (rowLines.some(line => line[0] !== '|' || line[width - 1] !== '|')) return null;
    const cells = [];
    const physical = Array(columnCount);
    const rule = borderByColumn[r];
    const pageBreakBefore = r > 0 && rule.every(Boolean) && pageBreaks.has(r);
    for (let c = 0; c < columnCount;) {
      let to = c + 1;
      while (to < columnCount && !rowLines.every(line => line[stops[to]] === '|')) to++;
      const covered = !rule[c];
      if (rule.slice(c, to).some(part => Boolean(part) === covered)) return null;
      let cell;
      if (covered) {
        cell = prior[c];
        if (!cell || cell.column !== c || cell.colspan !== to - c) return null;
        cell.rowspan++;
        const between = field(lines[first - 1], stops[c], stops[to]);
        if (between) appendLine(cell, first - 1, between);
      } else {
        const override = overrides.get(r * columnCount + c);
        cell = {
          column: c, colspan: to - c, rowspan: 1, lines: [],
          header: typeof override?.[5] === 'boolean' ? override[5] : r < headerRows,
          align: override ? alignments.has(override[2]) ? override[2] : null : attrs.align[c],
          valign: valignments.has(override?.[3]) ? override[3] : 'top',
          fill: colors.test(override?.[4] ?? '') ? override[4] : null,
        };
        if (withRanges) cell.ranges = [];
        cells.push(cell);
      }
      for (let index = first; index < end; index++) appendLine(cell, index, field(lines[index], stops[c], stops[to]));
      function appendLine(cell, index, value) {
        cell.lines.push(value);
        if (withRanges) cell.ranges.push({
          line: index, column: slice(lines[index], 0, stops[c] + 1).length + Number(lines[index][stops[c] + 1] === ' '),
        });
      }
      physical.fill(cell, c, to);
      c = to;
    }
    const heightMm = Array.isArray(metadata.rowHeightsMm) ? sizeMm(metadata.rowHeightsMm[r]) : null;
    rows.push({ cells, pageBreakBefore, heightMm });
    prior = physical;
  }
  for (const row of rows) for (const cell of row.cells) {
    while (cell.lines.at(-1) === '') {
      if (cell.lines.length === 1 && withRanges) cell.emptyRange = cell.ranges[0];
      cell.lines.pop();
      cell.ranges?.pop();
    }
    cell.source = unfold(cell.lines, metadata.fold === true, cell.ranges);
    delete cell.lines;
  }
  return { ...attrs, columnCount, rows };
}

// The reader uses the surrounding Markdown tree to rule out examples in
// fenced/indented code. Strip only the document's quote and list prefixes.
export function normalizeGridSource(source, from, to) {
  if (source[from] !== '+') return null;
  const start = source.lastIndexOf('\n', from - 1) + 1;
  const quoteDepth = (source.slice(start, from).match(/>/g) ?? []).length;
  const raw = source.slice(from, to);
  if (!quoteDepth) return raw;
  const pattern = new RegExp('^(?: *\u003e ?){' + quoteDepth + '}');
  return raw.split('\n').map((line, index) => index ? line.replace(pattern, '') : line).join('\n');
}

function splitLine(value, maxWidth, spansColumns) {
  const escapeJoint = spansColumns && value.includes('|') || /\+:?[-=]+:?\+/.test(value);
  if (!escapeJoint && displayWidth(value) <= maxWidth && !/[ \t]$|[↪↵␛]/u.test(value)) return [value];
  const parts = [];
  let current = '', width = 0;
  for (const char of value) {
    const escaped = char === '↪' || char === '↵' ? char + char
      : char === '␛' || escapeJoint && char in jointEscapes ? jointEscapes[char] : char;
    const increment = escaped !== char ? 2 : charWidth(char);
    if (width + increment > maxWidth - 2) {
      parts.push(current + '↪');
      current = '';
      width = 0;
    }
    width += increment;
    current += escaped;
  }
  parts.push(current + (/[ \t↪↵]$/u.test(current) ? '↵' : ''));
  return parts;
}

const maximumCellWidth = 64;

export function writeGridTable(table, serializeCell) {
  const columnCount = table.firstChild.childCount;
  const widths = Array(columnCount).fill(5);
  const layout = Array.from({ length: table.childCount }, () => Array(columnCount));
  const metadata = {};
  if (table.attrs.widths?.length) metadata.widths = table.attrs.widths;
  if (table.attrs.widthsMm.length) metadata.widthsMm = table.attrs.widthsMm;
  if (table.attrs.borderWidthPt) metadata.borderWidthPt = table.attrs.borderWidthPt;
  if (table.attrs.borders !== 'all') metadata.borders = table.attrs.borders;
  if (table.attrs.banded) metadata.banded = true;
  if (table.attrs.align?.some(Boolean)) metadata.align = table.attrs.align;
  const pageBreaks = [], overrides = [], rowHeightsMm = [];
  let fold = false, headerRows = 0;
  if (table.attrs.header) {
    for (let r = 0; r < table.childCount; r++) {
      const row = table.child(r);
      let header = true;
      row.forEach(cell => { if (!cell.attrs.covered && cell.type.name !== 'table_header') header = false; });
      if (!header) break;
      headerRows++;
    }
    if (headerRows < table.childCount && table.child(headerRows).firstChild.attrs.covered) headerRows = 0;
    for (let r = 0; r < headerRows; r++) table.child(r).forEach(cell => {
      if (!cell.attrs.covered && r + cell.attrs.rowspan > headerRows) headerRows = 0;
    });
  }
  if (table.attrs.header !== (headerRows > 0)) metadata.header = table.attrs.header;
  table.forEach((row, _, r) => {
    if (row.attrs.pageBreakBefore) pageBreaks.push(r);
    rowHeightsMm.push(row.attrs.heightMm);
    row.forEach((node, _offset, c) => {
      if (node.attrs.covered) return;
      const { rowspan, colspan, align, fill, valign } = node.attrs;
      const header = node.type.name === 'table_header';
      const inherited = table.attrs.align?.[c] ?? null;
      if (align !== inherited || fill || valign !== 'top' || header !== (r < headerRows)) {
        overrides.push([r, c, align, valign, fill, header]);
      }
      const source = serializeCell(node);
      const lines = [];
      for (const line of source.split('\n')) {
        const parts = splitLine(line, maximumCellWidth * colspan - 2, colspan > 1);
        if (parts.length > 1 || parts[0] !== line) fold = true;
        for (const part of parts) {
          lines.push(part);
          const target = Math.ceil((displayWidth(part) + 2 - (colspan - 1)) / colspan);
          for (let x = c; x < c + colspan; x++) widths[x] = Math.max(widths[x], target);
        }
      }
      const cell = { r, c, rowspan, colspan, lines, cursor: 0 };
      for (let y = r; y < r + rowspan; y++) layout[y].fill(cell, c, c + colspan);
    });
  });
  if (pageBreaks.length) metadata.pageBreaks = pageBreaks;
  if (rowHeightsMm.some(Boolean)) metadata.rowHeightsMm = rowHeightsMm;
  if (overrides.length) metadata.cells = overrides;
  if (fold) metadata.fold = true;
  const stops = [0];
  for (const width of widths) stops.push(stops.at(-1) + width + 1);
  const size = (from, to) => stops[to] - stops[from] - 1;
  const full = char => '+' + widths.map(width => char.repeat(width)).join('+') + '+';
  const output = [full('-')];
  const emptyRules = [];
  for (let r = 0; r < layout.length; r++) {
    const row = layout[r];
    let height = 1;
    for (let c = 0; c < columnCount; c += row[c].colspan) {
      const cell = row[c];
      if (cell.r + cell.rowspan === r + 1) height = Math.max(height, cell.lines.length - cell.cursor);
    }
    for (let i = 0; i < height; i++) {
      let line = '|';
      for (let c = 0; c < columnCount;) {
        const cell = row[c], end = c + cell.colspan;
        const value = cell.lines[cell.cursor++] ?? '';
        line += ' ' + value + ' '.repeat(size(c, end) - displayWidth(value) - 1) + '|';
        c = end;
      }
      output.push(line);
    }
    if (r + 1 === layout.length || r + 1 === headerRows) {
      output.push(full(r + 1 === headerRows ? '=' : '-'));
      continue;
    }
    const cut = row.map((cell, c) => layout[r + 1][c] !== cell);
    let rule = '';
    for (let c = 0; c < columnCount; c++) {
      const joint = cut[c] || cut[c - 1] ? '+' : row[c].c === c ? '|' : ' ';
      rule += joint + (cut[c] ? '-' : ' ').repeat(widths[c]);
    }
    if (!cut.some(Boolean)) emptyRules.push(output.length);
    output.push(rule + (cut.at(-1) ? '+' : '|'));
  }
  if (emptyRules.length) metadata.emptyRules = emptyRules;
  if (Object.keys(metadata).length) output[0] += ' ' + metadataPrefix + JSON.stringify(metadata) + metadataSuffix;
  return output.join('\n');
}
