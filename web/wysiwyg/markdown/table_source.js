import { wysiwygSchema } from '../schema.js';
import { readPipeCompatibleHtmlTable, tableNoteDefinitions } from '../tables/html.js';
import { remarkReferenceBackend } from './backend.js';
import { documentFromInfiniteAst } from './parser.js';
import { MarkdownPositionMapper } from './position_mapper.js';
import { markdownFromDocument } from './serializer.js';

export function createPipeTableConverter(readDocument) {
  let definitions;
  const getNoteDefinitions = () => definitions ??= tableNoteDefinitions(remarkReferenceBackend.parse(readDocument()));
  return source => {
    const table = readPipeCompatibleHtmlTable(source, wysiwygSchema, getNoteDefinitions);
    if (!table) return null;

    const references = new Set();
    table.descendants(node => {
      if (node.type === wysiwygSchema.nodes.footnote_reference) references.add(node.attrs.identifier);
    });
    if (references.size && Array.from(references).some(id => getNoteDefinitions().get(id) !== id)) return null;
    const suffix = Array.from(references, identifier => `\n\n[^${identifier}]: note`).join('');
    const doc = wysiwygSchema.nodes.doc.create(null, table);
    const markdown = markdownFromDocument(doc);
    const ast = remarkReferenceBackend.parse(markdown + suffix);
    // Keep the HTML whenever serializing and reparsing would change any
    // cell content, note, or layout information.
    const parsed = documentFromInfiniteAst(ast, wysiwygSchema);
    if (!parsed.firstChild.eq(table)
      || ast.children.length !== references.size + 1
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
