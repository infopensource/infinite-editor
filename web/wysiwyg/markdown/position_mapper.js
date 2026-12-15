import { parsePaperBlock } from "./paper_block.js";
import { remarkReferenceBackend } from "./backend.js";
import { BLOCK_METADATA, blockMetadata } from "./block_metadata.js";
import { parseFontSpan } from "../../font_format.js";
import { isTableMetadata } from "../tables/format.js";
import { tableNoteDefinitions, tableTextRanges } from "../tables/html.js";
import { readGridTable } from "../tables/grid.js";

const AST_LEAF_KINDS = new Set([
  "text", "code_inline", "math_inline", "hard_break", "image", "image_reference",
  "code_block", "math_block", "thematic_break", "page_break", "definition",
  "footnote_reference",
  "opaque_block", "opaque_inline",
]);

const PM_LEAF_TYPES = new Set([
  "code_block", "math_inline", "hard_break", "image", "math_block", "horizontal_rule",
  "page_break", "link_definition", "opaque_block", "opaque_inline",
  "footnote_reference", "authors",
]);

function astLeaves(documentNode) {
  const ranges = new Map((documentNode.source_map ?? []).map((entry) => [
    entry.path.join("."), entry,
  ]));
  const output = [];
  const visit = (nodes, parentPath = []) => {
    let fontDepth = 0;
    nodes.forEach((node, index) => {
      const path = [...parentPath, index];
      if (node.kind === "opaque_inline" && parseFontSpan(node.source)) { fontDepth++; return; }
      if (node.kind === "opaque_inline" && node.source === "</span>" && fontDepth > 0) { fontDepth--; return; }
      if (node.kind === "opaque_inline" && (BLOCK_METADATA.test(node.source) || isTableMetadata(node.source))
        && nodes.slice(index + 1).every(next => next.kind === "opaque_inline" && (BLOCK_METADATA.test(next.source) || isTableMetadata(next.source)))) return;
      if (node.kind === "paragraph") {
        const content = blockMetadata(node.children).children;
        if (content.length === 1 && content[0].kind === "text" && content[0].value === "\u00a0") return;
      }
      if (node.kind === "table") {
        const range = ranges.get(path.join("."));
        if (range) output.push({ node, range });
      }
      if (AST_LEAF_KINDS.has(node.kind)) {
        const range = ranges.get(path.join("."));
        if (range) output.push({ node, range });
        return;
      }
      if (Array.isArray(node.children)) visit(node.children, path);
    });
  };
  visit(documentNode.children);
  return output;
}

function proseMirrorLeaves(documentNode) {
  const output = [];
  const visit = (node, position, inTable = false) => {
    if (["table", "abstract", "author"].includes(node.type.name)) {
      output.push({ node, from: position, to: position + node.nodeSize });
      inTable = true;
    }
    if (inTable && node.type.name === "paragraph" && !node.content.size) {
      output.push({ node, from: position + 1, to: position + 1 });
    }
    if (node.isText) {
      output.push({ node, from: position, to: position + node.nodeSize });
      return;
    }
    if (PM_LEAF_TYPES.has(node.type.name)) {
      const contentStart = node.type.name === "code_block" ? position + 1 : position;
      const contentEnd = node.type.name === "code_block"
        ? contentStart + node.textContent.length
        : position + node.nodeSize;
      output.push({ node, from: contentStart, to: contentEnd });
      return;
    }
    node.forEach((child, offset) => {
      visit(child, position + offset + (node.type.name === "doc" ? 0 : 1), inTable);
    });
  };
  visit(documentNode, 0);
  return output;
}

function sourceContentRange(markdown, leaf) {
  const { node, range } = leaf;
  const value = node.kind === "text"
    ? node.value
    : ["code_inline", "math_inline", "code_block", "math_block"].includes(node.kind)
      ? node.value
      : null;
  if (typeof value !== "string" || value.length === 0) return range;
  const relative = markdown.slice(range.from, range.to).indexOf(value);
  return relative < 0
    ? range
    : { ...range, from: range.from + relative, to: range.from + relative + value.length };
}

function compatible(astNode, pmNode) {
  if (astNode.kind === "opaque_block" && pmNode.type.name === "opaque_block") return true;
  const expected = {
    text: "text",
    code_inline: "text",
    math_inline: "math_inline",
    hard_break: "hard_break",
    image: "image",
    image_reference: "image",
    code_block: "code_block",
    math_block: "math_block",
    thematic_break: "horizontal_rule",
    page_break: "page_break",
    definition: "link_definition",
    footnote_reference: "footnote_reference",
    table: "table",
    opaque_block: ["abstract", "author", "authors"].includes(astNode.syntax) ? astNode.syntax : "opaque_block",
    opaque_inline: "opaque_inline",
  }[astNode.kind];
  return expected === pmNode.type.name;
}

function interpolate(value, fromStart, fromEnd, toStart, toEnd) {
  if (fromEnd <= fromStart) return toStart;
  const ratio = Math.max(0, Math.min(1, (value - fromStart) / (fromEnd - fromStart)));
  return Math.round(toStart + ratio * (toEnd - toStart));
}

function* mapTableText(ast, table, leaves, markdown, noteDefinitions) {
  const source = markdown.slice(ast.range.from, ast.range.to);
  const html = tableTextRanges(ast.node.source, noteDefinitions);
  const sameSource = source === ast.node.source;
  let index = 0;
  let offset = 0;
  let cursor = 0;
  let mapped = false;
  for (const leaf of leaves) {
    const type = leaf.node.type.name;
    const value = leaf.node.isText ? leaf.node.text : type === "code_block" ? leaf.node.textContent : null;
    for (let next = index; next < html.length; next++) {
      const range = html[next];
      const start = value ? range.value?.indexOf(value, next === index ? offset : 0) : type === range.type ? 0 : -1;
      if (start === undefined || start < 0) continue;
      const raw = ast.node.source.slice(range.from, range.to);
      const location = sameSource ? range.from : source.indexOf(raw, cursor);
      if (location < 0) continue;
      const length = range.value?.length ?? 0;
      const end = start + (value?.length ?? 0);
      const complete = end >= length;
      index = complete ? next + 1 : next;
      offset = complete ? 0 : end;
      if (complete) cursor = location + raw.length;
      const sourceAt = position => ast.range.from + location + interpolate(position, 0, length, 0, raw.length);
      mapped = true;
      yield { sourceFrom: sourceAt(start), sourceTo: value ? sourceAt(end) : ast.range.from + location + raw.length, pmFrom: leaf.from, pmTo: leaf.to, html: true };
      break;
    }
  }
  if (mapped) return;
  const fallback = leaves[0]?.from ?? table.from;
  yield { sourceFrom: ast.range.from, sourceTo: ast.range.to, pmFrom: fallback, pmTo: fallback };
}

function* mapGridText(ast, table, leaves, markdown) {
  const grid = readGridTable(ast.node.source, true);
  if (!grid) return;
  const lineStarts = [];
  let from = ast.range.from;
  while (from < ast.range.to) {
    let start = from;
    while (start < ast.range.to && /[> \t]/.test(markdown[start])) start++;
    lineStarts.push(start);
    const end = markdown.indexOf("\n", from);
    if (end < 0) break;
    from = end + 1;
  }
  let cursor = 0, rowPosition = table.from + 1;
  for (const [r, row] of grid.rows.entries()) {
    const pmRow = table.node.child(r);
    let cellPosition = rowPosition + 1, column = 0;
    for (const cell of row.cells) {
      while (column < cell.column) cellPosition += pmRow.child(column++).nodeSize;
      const end = cellPosition + pmRow.child(column++).nodeSize;
      let offset = 0, rangeIndex = 0;
      while (leaves[cursor]?.from < cellPosition) cursor++;
      while (leaves[cursor]?.from < end) {
        const leaf = leaves[cursor++];
        const type = leaf.node.type.name;
        if (type === "paragraph" && cell.emptyRange && !leaf.node.content.size) {
          const origin = lineStarts[cell.emptyRange.line] + cell.emptyRange.column;
          yield { sourceFrom: origin, sourceTo: origin, pmFrom: leaf.from, pmTo: leaf.to, html: true };
        }
        const value = leaf.node.isText ? leaf.node.text
          : type === "footnote_reference" ? "[^" + leaf.node.attrs.identifier + "]"
            : type === "code_block" ? leaf.node.textContent : null;
        if (!value) continue;
        const start = cell.source.indexOf(value, offset);
        if (start < 0) continue;
        const finish = start + value.length;
        offset = finish;
        const pmAt = position => interpolate(position, start, finish, leaf.from, leaf.to);
        while (rangeIndex < cell.ranges.length) {
          const range = cell.ranges[rangeIndex];
          const limit = range.start + range.length;
          if (range.start >= finish) break;
          if (limit > start && range.length) {
            const first = Math.max(start, range.start), last = Math.min(finish, limit);
            const origin = lineStarts[range.line] + range.column;
            const sourceAt = position => interpolate(position, range.start, limit, origin, origin + range.rawLength);
            yield { sourceFrom: sourceAt(first), sourceTo: sourceAt(last), pmFrom: pmAt(first), pmTo: pmAt(last), html: true };
          }
          if (limit >= finish) break;
          rangeIndex++;
        }
      }
      cellPosition = end;
    }
    rowPosition += pmRow.nodeSize;
  }
}

export class MarkdownPositionMapper {
  constructor(ast, documentNode, markdown) {
    const astItems = astLeaves(ast);
    const pmItems = proseMirrorLeaves(documentNode);
    this.segments = [];
    let pmIndex = 0;
    let noteDefinitions;
    let hasGrid = false;
    let paperContext;
    for (const astItem of astItems) {
      const html = astItem.node.kind === "opaque_block" && astItem.node.syntax === "html"
        && /^\s*<table(?=[\s>])/i.test(astItem.node.source);
      const grid = astItem.node.kind === "opaque_block" && astItem.node.syntax === "grid_table";
      while (pmIndex < pmItems.length && !compatible(astItem.node, pmItems[pmIndex].node)
        && !((grid || html) && pmItems[pmIndex].node.type.name === "table")) {
        pmIndex += 1;
      }
      if (pmIndex >= pmItems.length) break;
      const pmItem = pmItems[pmIndex];
      if (["abstract", "author"].includes(pmItem.node.type.name)) {
        pmIndex++;
        while (pmIndex < pmItems.length && pmItems[pmIndex].from < pmItem.to) pmIndex++;
        const paper = parsePaperBlock(astItem.node.source);
        if (paper) {
          const { body, bodyOffset } = paper;
          const innerDoc = documentNode.type.create(null, pmItem.node.content);
          if (!paperContext) {
            paperContext = { links: ast.children.filter(node => node.kind === 'definition').map(node => node.source).join('\n'), notes: new Set() };
            const visit = nodes => { for (const node of nodes) {
              if (node.kind === 'footnote_definition') paperContext.notes.add(node.identifier);
              if (node.children) visit(node.children);
            } };
            visit(ast.children);
          }
          const innerAst = remarkReferenceBackend.parse(body, paperContext);
          const mapping = new MarkdownPositionMapper(innerAst, innerDoc, body);
          const base = astItem.range.from + bodyOffset;
          for (const segment of mapping.segments) this.segments.push({
            ...segment, sourceFrom: base + segment.sourceFrom, sourceTo: base + segment.sourceTo,
            pmFrom: pmItem.from + 1 + segment.pmFrom, pmTo: pmItem.from + 1 + segment.pmTo,
          });
        }
        continue;
      }
      if (pmItem.node.type.name === "table") {
        pmIndex++;
        if (html || grid) {
          const start = pmIndex;
          while (pmIndex < pmItems.length && pmItems[pmIndex].from < pmItem.to) pmIndex++;
          if (!grid) noteDefinitions ??= tableNoteDefinitions(ast);
          hasGrid ||= grid;
          const leaves = pmItems.slice(start, pmIndex);
          const map = grid
            ? mapGridText(astItem, pmItem, leaves, markdown)
            : mapTableText(astItem, pmItem, leaves, markdown, noteDefinitions);
          for (const segment of map) {
            this.segments.push(segment);
          }
        }
        continue;
      }
      const source = sourceContentRange(markdown, astItem);
      this.segments.push({
        sourceFrom: source.from,
        sourceTo: source.to,
        pmFrom: pmItem.from,
        pmTo: pmItem.to,
      });
      pmIndex += 1;
    }
    this.sourceSegments = hasGrid ? [...this.segments].sort((a, b) => a.sourceFrom - b.sourceFrom) : this.segments;
    this.sourceLength = markdown.length;
    this.pmLength = documentNode.content.size;
  }

  sourceToProseMirror(position) {
    const value = Math.max(0, Math.min(Number(position) || 0, this.sourceLength));
    const containing = this.sourceSegments.find((segment) => (
      value >= segment.sourceFrom && value <= segment.sourceTo
    ));
    if (containing) {
      return interpolate(value, containing.sourceFrom, containing.sourceTo, containing.pmFrom, containing.pmTo);
    }
    const next = this.sourceSegments.find((segment) => segment.sourceFrom > value);
    if (next) return next.pmFrom;
    return this.sourceSegments.at(-1)?.pmTo ?? 1;
  }

  proseMirrorToSource(position) {
    const value = Math.max(0, Math.min(Number(position) || 0, this.pmLength));
    const containing = this.segments.find(segment => segment.html && value === segment.pmFrom)
      ?? this.segments.find(segment => value >= segment.pmFrom && value <= segment.pmTo);
    if (containing) {
      return interpolate(value, containing.pmFrom, containing.pmTo, containing.sourceFrom, containing.sourceTo);
    }
    const next = this.segments.find((segment) => segment.pmFrom > value);
    if (next) return next.sourceFrom;
    return this.segments.at(-1)?.sourceTo ?? 0;
  }
}
