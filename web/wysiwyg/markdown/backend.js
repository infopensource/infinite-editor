import { noteReferencePattern } from "../../notes.js";
import { coalescePaperBlocks } from "./paper_block.js";
import { unified } from "unified";
import remarkDirective from "remark-directive";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import remarkParse from "remark-parse";
import { infiniteAstFromRemark } from "./infinite_ast.js";
import { normalizeGridSource, readGridTable } from "../tables/grid.js";
import { collectHtmlTableNoteIds } from "../tables/html.js";

const processor = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkMath)
  .use(remarkDirective);

export function parseTree(source) {
  return coalescePaperBlocks(processor.parse(source), source);
}

function walkBlocks(node, visit) {
  if (visit(node) === false) return;
  if (node.type !== "paragraph" && node.type !== "table") {
    for (const child of node.children ?? []) walkBlocks(child, visit);
  }
}

function findGrids(root, source) {
  const grids = new Map();
  if (!source.includes("+-") && !source.includes("+:") && !source.includes("+=")) return grids;
  walkBlocks(root, node => {
    if (!["paragraph", "table"].includes(node.type)) return;
    const from = node.position?.start.offset, to = node.position?.end.offset;
    const raw = normalizeGridSource(source, from, to);
    const table = raw && readGridTable(raw);
    if (table) grids.set(from, { source: raw, table });
  });
  return grids;
}

function noteIds(root, output) {
  walkBlocks(root, node => {
    if (node.type === "footnoteDefinition") output.add(node.identifier);
  });
}

function gridNotes(grids, output, depth = 0) {
  if (depth >= 32) return;
  for (const { table } of grids.values()) {
    for (const row of table.rows) for (const cell of row.cells) {
      if (!cell.source.includes("[^") || !cell.source.includes("]:")) continue;
      const tree = parseTree(cell.source);
      noteIds(tree, output);
      gridNotes(findGrids(tree, cell.source), output, depth + 1);
    }
  }
}

export function collectGridNoteIds(table, output) {
  gridNotes(new Map([[0, { table }]]), output);
}

// The desktop/browser bridge receives the Rust AST. This adapter also parses
// blocks synchronously for the editor's history, source conversions and maps.
export const remarkReferenceBackend = Object.freeze({
  name: "remark-reference",
  parse(markdown, context = null) {
    let root = parseTree(markdown);
    const grids = findGrids(root, markdown);
    const legacyNotes = markdown.includes("data-footnote-definition");
    if (!grids.size && !legacyNotes && !context?.notes?.size && !context?.links) return infiniteAstFromRemark(root, markdown);
    const local = new Set();
    noteIds(root, local);
    const embedded = new Set();
    gridNotes(grids, embedded);
    if (legacyNotes) walkBlocks(root, node => {
      if (node.type === "html") collectHtmlTableNoteIds(node.value, embedded);
    });
    const definitions = [];
    const normalized = value => value.trim().replace(/\s+/gu, " ").toLowerCase().toUpperCase().toLowerCase();
    for (const match of markdown.matchAll(noteReferencePattern)) {
      const id = normalized(match[1]);
      if (!local.has(id) && (embedded.has(id) || context?.notes?.has(id))) {
        definitions.push("[^" + id + "]: note");
        local.add(id);
      }
    }
    if (context?.links && markdown.includes("[")) definitions.push(context.links);
    if (definitions.length) {
      const original = markdown.length;
      root = parseTree(markdown + "\n\n" + definitions.join("\n\n"));
      root.children = root.children.filter(node => node.position.start.offset < original);
    }
    return infiniteAstFromRemark(root, markdown, grids);
  },
});

export function assertMarkdownAstBackend(backend) {
  if (!backend || typeof backend.parse !== "function") {
    throw new TypeError("Markdown AST backend 必须实现 parse(markdown)");
  }
  return backend;
}
