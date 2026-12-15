import { parseAuthors } from "./authors.js";
import { parsePaperBlock } from "./paper_block.js";
import { Fragment } from "prosemirror-model";
import { assertInfiniteAst } from "./infinite_ast.js";
import { blockMetadata } from "./block_metadata.js";
import { parseFontSpan } from "../../font_format.js";
import { readTableMetadata } from "../tables/format.js";
import { normalizeTable } from "../tables/state.js";
import { readHtmlTable, tableNoteDefinitions } from "../tables/html.js";
import { collectGridNoteIds, remarkReferenceBackend } from "./backend.js";
import { readGridTable } from "../tables/grid.js";

function findContextForPaperBlock(nodes, notes) {
  for (const node of nodes) {
    if (node.kind === 'footnote_definition') notes.add(node.identifier);
    if (node.children) findContextForPaperBlock(node.children, notes);
  }
}

function withMark(nodes, mark) {
  return nodes.map((node) => node.mark(mark.addToSet(node.marks)));
}

function definitionMap(documentNode, inherited) {
  const definitions = new Map(inherited?.definitions);
  for (const node of documentNode.children) {
    if (node.kind === "definition") definitions.set(node.identifier.toLowerCase(), node);
  }
  return definitions;
}

export function documentFromInfiniteAst(input, schema, inherited = null) {
  const documentNode = assertInfiniteAst(input);
  const definitions = definitionMap(documentNode, inherited);
  let noteDefinitions;
  let gridContext;
  const grids = new WeakMap();
  const gridFrom = node => {
    let grid = grids.get(node);
    if (grid === undefined) {
      grid = readGridTable(node.source);
      grids.set(node, grid);
    }
    return grid;
  };
  const findContext = nodes => {
    for (const node of nodes) {
      if (node.kind === "footnote_definition") gridContext.notes.add(node.identifier);
      if (node.kind === "opaque_block" && node.syntax === "grid_table") {
        const grid = gridFrom(node);
        if (grid) collectGridNoteIds(grid, gridContext.notes);
      }
      if (node.children) findContext(node.children);
    }
  };
  const opaque = (name, node) => schema.nodes[name].create({
    source: node.source ?? "",
    kind: node.syntax ?? node.kind,
  });

  const inline = (nodes, inherited = []) => {
    const stack = [inherited];
    return nodes.flatMap((node) => {
      const opening = node.kind === "opaque_inline" && parseFontSpan(node.source);
      if (opening) {
        stack.push(schema.marks[opening.type].create({ value: opening.value }).addToSet(stack.at(-1)));
        return [];
      }
      if (node.kind === "opaque_inline" && node.source === "</span>" && stack.length > 1) {
        stack.pop();
        return [];
      }
      const marks = stack.at(-1);
      const result = inlineNode(node, marks);
      return node.children || node.kind === "code_inline" ? result
        : result.map(child => child.mark(marks.reduce((current, mark) => mark.addToSet(current), child.marks)));
    });
  };

  const inlineNode = (node, marks) => {
    const children = () => inline(node.children, marks);
    switch (node.kind) {
      case "text":
        return node.value ? [schema.text(node.value)] : [];
      case "emphasis":
        return withMark(children(), schema.marks.em.create());
      case "strong":
        return withMark(children(), schema.marks.strong.create());
      case "strike":
        return withMark(children(), schema.marks.strike.create());
      case "code_inline":
        return [schema.text(node.value, [schema.marks.code.create()])];
      case "hard_break":
        return [schema.nodes.hard_break.create()];
      case "link":
        return withMark(children(), schema.marks.link.create({
          href: node.href,
          title: node.title ?? null,
        }));
      case "link_reference": {
        const definition = definitions.get(node.identifier.toLowerCase());
        if (!definition) return [opaque("opaque_inline", node)];
        return withMark(children(), schema.marks.link.create({
          href: definition.href,
          title: definition.title ?? null,
        }));
      }
      case "footnote_reference":
        return [schema.nodes.footnote_reference.create({ identifier: node.identifier })];
      case "image":
        return [schema.nodes.image.create({
          src: node.src,
          alt: node.alt ?? null,
          title: node.title ?? null,
        })];
      case "image_reference": {
        const definition = definitions.get(node.identifier.toLowerCase());
        if (!definition) return [opaque("opaque_inline", node)];
        return [schema.nodes.image.create({
          src: definition.href,
          alt: node.alt ?? null,
          title: definition.title ?? null,
        })];
      }
      case "math_inline":
        return [schema.nodes.math_inline.create({ value: node.value })];
      case "opaque_inline":
      default:
        return [opaque("opaque_inline", node)];
    }
  };

  const alignedBlock = (node, type, attrs = {}) => {
    const { children, attrs: metadata } = blockMetadata(node.children);
    const content = children.length === 1 && children[0].kind === "text" && children[0].value === "\u00a0" ? [] : children;
    return type.create({ ...attrs, textAlign: metadata.textAlign, indent: metadata.indent }, inline(content));
  };

  const blocks = (nodes) => nodes.flatMap((node) => {
    switch (node.kind) {
      case "paragraph":
        return [alignedBlock(node, schema.nodes.paragraph)];
      case "heading":
        return [alignedBlock(node, schema.nodes.heading, { level: node.level })];
      case "blockquote":
        return [schema.nodes.blockquote.create(null, blocks(node.children))];
      case "code_block": {
        const params = [node.language, node.meta].filter(Boolean).join(" ");
        const content = node.value ? schema.text(node.value) : null;
        return [schema.nodes.code_block.create({ params }, content)];
      }
      case "thematic_break":
        return [schema.nodes.horizontal_rule.create()];
      case "math_block":
        return [schema.nodes.math_block.create({ value: node.value, meta: node.meta ?? null })];
      case "list": {
        const type = node.ordered ? schema.nodes.ordered_list : schema.nodes.bullet_list;
        const attrs = node.ordered ? { order: node.start ?? 1 } : null;
        return [type.create(attrs, node.children.map((item) => {
          const content = blocks(item.children);
          if (content.length === 0 || content[0].type !== schema.nodes.paragraph) {
            content.unshift(schema.nodes.paragraph.create());
          }
          const metadata = blockMetadata(item.children[0]?.children ?? []).attrs;
          return schema.nodes.list_item.create({ checked: item.checked ?? null, indent: metadata.listIndent, continuation: metadata.continuation && content[0].content.size === 0 }, content);
        }))];
      }
      case "table": {
        const first = readTableMetadata(node.children[0]?.children[0]?.children || []);
        const tableAttrs = first.table || {};
        return [normalizeTable(schema.nodes.table.create(
          { align: node.align ?? [], ...tableAttrs },
          node.children.map((row, rowIndex) => {
            const rowMetadata = rowIndex === 0 ? first : readTableMetadata(row.children[0]?.children || []);
            return schema.nodes.table_row.create(
              { pageBreakBefore: rowIndex > 0 && rowMetadata.pageBreakBefore, heightMm: rowMetadata.heightMm },
              row.children.map((cell, cellIndex) => {
                const metadata = cellIndex === 0 ? rowMetadata : readTableMetadata(cell.children);
                const { children, attrs } = blockMetadata(metadata.children);
                return schema.nodes[rowIndex === 0 && tableAttrs.header !== false ? "table_header" : "table_cell"].create(
                  { align: attrs.textAlign ?? node.align?.[cellIndex] ?? null, ...metadata.cell },
                  schema.nodes.paragraph.create(null, inline(children)),
                );
              }),
            );
          }),
        ))];
      }
      case "page_break":
        return [schema.nodes.page_break.create({ source: node.source })];
      case "definition":
        return [schema.nodes.link_definition.create({
          identifier: node.identifier,
          href: node.href,
          title: node.title ?? null,
          source: node.source ?? "",
        })];
      case "footnote_definition": {
        const content = blocks(node.children);
        return [schema.nodes.footnote_definition.create(
          { identifier: node.identifier },
          content.length ? content : [schema.nodes.paragraph.create()],
        )];
      }
      case "opaque_block":
        if (node.syntax === "authors") {
          const paper = parsePaperBlock(node.source);
          const data = paper?.tag === "authors" ? parseAuthors(paper.body) : null;
          return data ? [schema.nodes.authors.create({ data })] : [opaque("opaque_block", node)];
        }
        if (node.syntax === "abstract" || node.syntax === "author") {
          const paper = parsePaperBlock(node.source);
          if (paper?.tag === node.syntax) {
            const context = { definitions, notes: new Set(inherited?.notes), links: [...definitions.values()].map(value => value.source).filter(Boolean).concat(inherited?.links || []).join("\n") };
            findContextForPaperBlock(documentNode.children, context.notes);
            const content = documentFromInfiniteAst(remarkReferenceBackend.parse(paper.body, context), schema, context);
            return [schema.nodes[paper.tag].create(paper.tag === "abstract" ? { title: paper.title } : null, content.content)];
          }
        }
        if (node.syntax === "grid_table") {
          const grid = gridFrom(node);
          if (grid) {
            if (!gridContext) {
              gridContext = {
                notes: new Set(inherited?.notes),
                links: [...definitions.values()].map(definition => definition.source).filter(Boolean).concat(inherited?.links || []).join("\n"),
              };
              findContext(documentNode.children);
            }
            const types = schema.nodes;
            const rows = grid.rows.map(row => Array(grid.columnCount).fill(null));
            grid.rows.forEach((row, r) => row.cells.forEach(cell => {
              const doc = documentFromInfiniteAst(remarkReferenceBackend.parse(cell.source, gridContext), schema, gridContext);
              const type = cell.header ? types.table_header : types.table_cell;
              rows[r][cell.column] = type.create({
                align: cell.align, valign: cell.valign, fill: cell.fill,
                colspan: cell.colspan, rowspan: cell.rowspan,
              }, doc.content);
              for (let y = r; y < r + cell.rowspan; y++) {
                for (let x = cell.column; x < cell.column + cell.colspan; x++) {
                  if (!rows[y][x]) rows[y][x] = type.createAndFill({ covered: true, align: grid.align[x] });
                }
              }
            }));
            return [normalizeTable(types.table.create({
              align: grid.align, widths: grid.widths, widthsMm: grid.widthsMm, borderWidthPt: grid.borderWidthPt, header: grid.header,
              borders: grid.borders, banded: grid.banded,
            }, rows.map((cells, r) => types.table_row.create({
              pageBreakBefore: grid.rows[r].pageBreakBefore, heightMm: grid.rows[r].heightMm,
            }, cells))))];
          }
        }
        if (node.syntax === "html") {
          noteDefinitions ??= tableNoteDefinitions(documentNode);
          const table = readHtmlTable(node.source, schema, noteDefinitions);
          if (table) return [table];
        }
        return [opaque("opaque_block", node)];
      default:
        return [opaque("opaque_block", node)];
    }
  });

  const content = blocks(documentNode.children);
  if (content.at(-1)?.type === schema.nodes.page_break) {
    content.push(schema.nodes.paragraph.create());
  }
  return schema.nodes.doc.create(null, Fragment.fromArray(
    content.length > 0 ? content : [schema.nodes.paragraph.create()],
  ));
}
