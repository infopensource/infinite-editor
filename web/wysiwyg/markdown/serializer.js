import { MarkdownSerializer, defaultMarkdownSerializer } from "prosemirror-markdown";
import { PAGE_BREAK_SOURCE } from "./dialect.js";
import { canUsePipeTable, serializeHtmlTable } from "../tables/html.js";
import { cellFormatMarker, tableFormatMarker, ROW_PAGE_BREAK } from "../tables/format.js";

const EMPTY_PARAGRAPH_SOURCE = "&nbsp;";

function writeBlockMetadata(state, node, parent, index) {
  if (node.attrs.textAlign) state.write(`<!-- infinite-editor:align=${node.attrs.textAlign} -->`);
  if (node.attrs.indent) state.write(`<!-- infinite-editor:indent=${node.attrs.indent} -->`);
  if (index === 0 && parent?.type.name === "list_item" && parent.attrs.indent) {
    state.write(`<!-- infinite-editor:list-indent=${parent.attrs.indent} -->`);
  }
  if (index === 0 && parent?.type.name === "list_item" && parent.attrs.continuation) {
    state.write("<!-- infinite-editor:continuation=1 -->");
  }
}

function escapeTablePipes(value) {
  return value.replace(/(\\*)\|/gu, (_pipe, slashes) => slashes.length % 2 ? `${slashes}|` : `${slashes}\\|`)
    .replace(/ {2}\n/gu, "<br>").replaceAll("\n", "<br>")
    // The pipe parser trims padding at both cell edges.
    .replace(/^[ \t]+|[ \t]+$/gu, padding => padding.replace(/[ \t]/g, character => character === " " ? "&#32;" : "&#9;"));
}

function alignmentMarker(value) {
  if (value === "left") return ":---";
  if (value === "right") return "---:";
  if (value === "center") return ":---:";
  return "---";
}

const nodes = {
  ...defaultMarkdownSerializer.nodes,
  ordered_list(state, node) {
    // CommonMark only lets a list starting at 1 interrupt a paragraph.
    // Split continuations may resume any number, so retain a block boundary.
    if (node.attrs.order !== 1 && state.closed?.isTextblock) state.flushClose(2);
    defaultMarkdownSerializer.nodes.ordered_list(state, node);
  },
  hard_break(state) {
    state.write(" ".repeat(2));
    state.write("\n");
  },
  heading(state, node) {
    state.write("#".repeat(node.attrs.level) + " ");
    state.renderInline(node);
    writeBlockMetadata(state, node);
    state.closeBlock(node);
  },
  paragraph(state, node, parent, index) {
    if (node.attrs.textAlign || node.attrs.indent || (index === 0 && parent.type.name === "list_item" && (parent.attrs.indent || parent.attrs.continuation))) {
      if (node.childCount) state.renderInline(node);
      else state.write(EMPTY_PARAGRAPH_SOURCE);
      writeBlockMetadata(state, node, parent, index);
      state.closeBlock(node);
      return;
    }
    if (node.childCount === 0) {
      // The parser adds one caret host after a trailing page break. It is UI
      // scaffolding, not an authored blank line.
      if (
        index === parent.childCount - 1
        && index > 0
        && parent.child(index - 1).type.name === "page_break"
      ) return;
      state.write(EMPTY_PARAGRAPH_SOURCE);
      state.closeBlock(node);
      return;
    }
    defaultMarkdownSerializer.nodes.paragraph(state, node);
  },
  list_item(state, node) {
    if (node.attrs.checked !== null) state.write(node.attrs.checked ? "[x] " : "[ ] ");
    state.renderContent(node);
  },
  math_inline(state, node) {
    const runs = node.attrs.value.match(/\$+/gu) ?? [];
    const delimiter = "$".repeat(Math.max(0, ...runs.map((run) => run.length)) + 1);
    state.write(`${delimiter}${node.attrs.value}${delimiter}`);
  },
  math_block(state, node) {
    const meta = node.attrs.meta ? ` ${node.attrs.meta}` : "";
    state.write(`$$${meta}\n${node.attrs.value}\n$$`);
    state.closeBlock(node);
  },
  page_break(state, node) {
    state.write(node.attrs.source || PAGE_BREAK_SOURCE);
    state.closeBlock(node);
  },
  link_definition(state, node) {
    const title = node.attrs.title
      ? ` "${String(node.attrs.title).replaceAll('"', '\\"')}"`
      : "";
    state.write(
      node.attrs.source || `[${node.attrs.identifier}]: ${node.attrs.href}${title}`,
    );
    state.closeBlock(node);
  },
  footnote_definition(state, node) {
    state.wrapBlock("    ", `[^${node.attrs.identifier}]: `, node, () => state.renderContent(node));
  },
  footnote_reference(state, node) {
    state.write(`[^${node.attrs.identifier}]`);
  },
  opaque_block(state, node) {
    state.write(node.attrs.source);
    state.closeBlock(node);
  },
  opaque_inline(state, node) {
    state.write(node.attrs.source);
  },
  table(state, node) {
    state.flushClose();
    if (!canUsePipeTable(node)) {
      state.text(serializeHtmlTable(node), false);
      state.closeBlock(node);
      return;
    }
    const rows = [];
    const tableMarker = tableFormatMarker(node.attrs);
    for (let rowIndex = 0; rowIndex < node.childCount; rowIndex += 1) {
      const row = node.child(rowIndex);
      const cells = [];
      for (let cellIndex = 0; cellIndex < row.childCount; cellIndex += 1) {
        const cell = row.child(cellIndex);
        const paragraph = cell.firstChild;
        const documentNode = node.type.schema.nodes.doc.create(null, [paragraph]);
        let value = paragraph.childCount ? escapeTablePipes(markdownSerializer.serialize(documentNode)) : "";
        const columnAlign = node.attrs.align?.[cellIndex] ?? null;
        if (cell.attrs.align && cell.attrs.align !== columnAlign) value += `<!-- infinite-editor:align=${cell.attrs.align} -->`;
        value += cellFormatMarker(cell.attrs);
        if (cellIndex === 0) {
          if (rowIndex === 0) value += tableMarker;
          if (rowIndex > 0 && row.attrs.pageBreakBefore) value += ROW_PAGE_BREAK;
        }
        cells.push(value);
      }
      rows.push(`| ${cells.join(" | ")} |`);
      if (rowIndex === 0) {
        const align = node.attrs.align ?? [];
        rows.push(`| ${cells.map((_, index) => alignmentMarker(align[index])).join(" | ")} |`);
      }
    }
    state.text(rows.join("\n"), false);
    state.closeBlock(node);
  },
  table_row() {
    throw new Error("table_row 必须由 table serializer 处理");
  },
  table_header() {
    throw new Error("table_header 必须由 table serializer 处理");
  },
  table_cell() {
    throw new Error("table_cell 必须由 table serializer 处理");
  },
};

const marks = {
  ...defaultMarkdownSerializer.marks,
  strike: {
    open: "~~",
    close: "~~",
    mixable: true,
    expelEnclosingWhitespace: true,
  },
};

export const markdownSerializer = new MarkdownSerializer(nodes, marks, {
  tightLists: true,
  // Literal text must not become math after a source-mode round trip. Math
  // nodes write their own delimiters and raw TeX above, bypassing this escape.
  escapeExtraCharacters: /\$/gu,
});

export function markdownFromDocument(documentNode) {
  return markdownSerializer.serialize(documentNode, { tightLists: true });
}
