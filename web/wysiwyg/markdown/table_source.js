import { wysiwygSchema } from '../schema.js';
import { canUsePipeTable, readHtmlTable, readPipeCompatibleHtmlTable, tableNoteDefinitions } from '../tables/html.js';
import { readGridTable } from '../tables/grid.js';
import { remarkReferenceBackend } from './backend.js';
import { documentFromInfiniteAst } from './parser.js';
import { MarkdownPositionMapper } from './position_mapper.js';
import { markdownFromDocument } from './serializer.js';

export function createPipeTableConverter(readDocument) {
  let definitions;
  const getNoteDefinitions = () => definitions ??= tableNoteDefinitions(remarkReferenceBackend.parse(readDocument()));
  return (source, fromGrid = false) => {
    const noteContext = () => ({ notes: new Set(getNoteDefinitions().values()) });
    let table;
    if (fromGrid) {
      const grid = readGridTable(source);
      if (!grid || grid.rows.some((row, r) => row.cells.some(cell =>
        cell.rowspan !== 1 || cell.colspan !== 1 || cell.header !== (r === 0 && grid.header)))) return null;
      const ast = remarkReferenceBackend.parse(source);
      if (ast.children[0]?.syntax !== 'grid_table' || ast.children.length !== 1) return null;
      table = documentFromInfiniteAst(ast, wysiwygSchema).firstChild;
      if (!canUsePipeTable(table)) return null;
      if (source.includes('[^')) {
        const context = noteContext();
        table = documentFromInfiniteAst(remarkReferenceBackend.parse(source, context), wysiwygSchema, context).firstChild;
      }
    } else {
      table = readPipeCompatibleHtmlTable(source, wysiwygSchema, getNoteDefinitions);
      // Migrate persisted tables produced by the editor's earlier serializer.
      if (!table && /^<table class="infinite-editor-table infinite-table-borders-(?:all|outer|none)(?: infinite-table-banded)?" data-table-header="(?:true|false)"[\s>]/.test(source)) {
        table = readHtmlTable(source, wysiwygSchema, source.includes('[^') ? getNoteDefinitions() : null);
        if (table && canUsePipeTable(table)) table = null;
      }
    }
    if (!table) return null;

    const references = new Set();
    table.descendants(node => {
      if (node.type === wysiwygSchema.nodes.footnote_reference) references.add(node.attrs.identifier);
    });
    const doc = wysiwygSchema.nodes.doc.create(null, table);
    const markdown = markdownFromDocument(doc);
    const grid = !canUsePipeTable(table);
    const localReferences = new Set();
    table.descendants(node => {
      if (node.type === wysiwygSchema.nodes.footnote_definition) localReferences.add(node.attrs.identifier);
    });
    const external = [...references].filter(id => !localReferences.has(id));
    if (external.some(id => getNoteDefinitions().get(id) !== id)) return null;
    const suffix = external.map(identifier => `\n\n[^${identifier}]: note`).join('');
    const ast = remarkReferenceBackend.parse(markdown + suffix);
    // Keep the HTML whenever serializing and reparsing would change any
    // cell content, note, or layout information.
    const parsed = documentFromInfiniteAst(ast, wysiwygSchema);
    if (!parsed.firstChild.eq(table)
      || ast.children.length !== external.length + 1
      || (grid ? ast.children[0]?.syntax !== 'grid_table' : ast.children[0]?.kind !== 'table')
      || ast.children.slice(1).some(node => node.kind !== 'footnote_definition' || !references.has(node.identifier))) return null;
    let before, after;
    return {
      markdown,
      mapOffset(offset) {
        if (offset === 0) return 0;
        if (offset === source.length) return markdown.length;
        before ??= new MarkdownPositionMapper(remarkReferenceBackend.parse(source + suffix), doc, source);
        after ??= new MarkdownPositionMapper(ast, doc, markdown);
        return after.proseMirrorToSource(before.sourceToProseMirror(offset));
      },
    };
  };
}
