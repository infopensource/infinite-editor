import { BLOCK_METADATA, blockMetadata } from "./block_metadata.js";
import { isTableMetadata } from "../tables/format.js";
import { tableNoteDefinitions, tableTextRanges } from "../tables/html.js";

const AST_LEAF_KINDS = new Set([
  "text", "code_inline", "math_inline", "hard_break", "image", "image_reference",
  "code_block", "math_block", "thematic_break", "page_break", "definition",
  "footnote_reference",
  "opaque_block", "opaque_inline",
]);

const PM_LEAF_TYPES = new Set([
  "code_block", "math_inline", "hard_break", "image", "math_block", "horizontal_rule",
  "page_break", "link_definition", "opaque_block", "opaque_inline",
  "footnote_reference",
]);

function astLeaves(documentNode) {
  const ranges = new Map((documentNode.source_map ?? []).map((entry) => [
    entry.path.join("."), entry,
  ]));
  const output = [];
  const visit = (nodes, parentPath = []) => {
    nodes.forEach((node, index) => {
      const path = [...parentPath, index];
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
    if (node.type.name === "table") {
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
    opaque_block: "opaque_block",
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

export class MarkdownPositionMapper {
  constructor(ast, documentNode, markdown) {
    const astItems = astLeaves(ast);
    const pmItems = proseMirrorLeaves(documentNode);
    this.segments = [];
    let pmIndex = 0;
    let noteDefinitions;
    for (const astItem of astItems) {
      const html = astItem.node.kind === "opaque_block" && astItem.node.syntax === "html"
        && /^\s*<table(?=[\s>])/i.test(astItem.node.source);
      while (pmIndex < pmItems.length && !compatible(astItem.node, pmItems[pmIndex].node)
        && !(html && pmItems[pmIndex].node.type.name === "table")) {
        pmIndex += 1;
      }
      if (pmIndex >= pmItems.length) break;
      const pmItem = pmItems[pmIndex];
      if (pmItem.node.type.name === "table") {
        pmIndex++;
        if (html) {
          const start = pmIndex;
          while (pmIndex < pmItems.length && pmItems[pmIndex].from < pmItem.to) pmIndex++;
          noteDefinitions ??= tableNoteDefinitions(ast);
          for (const segment of mapTableText(astItem, pmItem, pmItems.slice(start, pmIndex), markdown, noteDefinitions)) {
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
    this.sourceLength = markdown.length;
    this.pmLength = documentNode.content.size;
  }

  sourceToProseMirror(position) {
    const value = Math.max(0, Math.min(Number(position) || 0, this.sourceLength));
    const containing = this.segments.find((segment) => (
      value >= segment.sourceFrom && value <= segment.sourceTo
    ));
    if (containing) {
      return interpolate(value, containing.sourceFrom, containing.sourceTo, containing.pmFrom, containing.pmTo);
    }
    const next = this.segments.find((segment) => segment.sourceFrom > value);
    if (next) return next.pmFrom;
    return this.segments.at(-1)?.pmTo ?? 1;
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
