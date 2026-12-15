import { Fragment } from "prosemirror-model";
import { Selection, TextSelection } from "prosemirror-state";
import { tableAt, cellCaret } from "../tables/state.js";

function insertNode(node) {
  return (state, dispatch) => {
    if (dispatch) dispatch(state.tr.replaceSelectionWith(node, false).scrollIntoView());
    return true;
  };
}

function insertTable(node) {
  return (state, dispatch) => {
    if (!dispatch) return true;
    const context = tableAt(state.doc, state.selection.from);
    const tr = context ? state.tr.insert(context.pos + context.node.nodeSize, node) : state.tr.replaceSelectionWith(node, false);
    let tablePosition = null;
    tr.steps[0]?.getMap().forEach((_oldStart, _oldEnd, newStart, newEnd) => {
      tr.doc.nodesBetween(newStart, newEnd, (candidate, position) => {
        if (candidate.type !== node.type) return;
        tablePosition = position;
        return false;
      });
    });
    if (tablePosition !== null) tr.setSelection(cellCaret(tr.doc, tablePosition + 2));
    dispatch(tr.scrollIntoView());
    return true;
  };
}

// The Markdown wrapper is a top-level block, even when the caret is in a list or table.
function insertPaperBlock(schema, tag, attrs = null) {
  return (state, dispatch) => {
    if (!dispatch) return true;
    const { $to } = state.selection;
    const node = schema.nodes[tag].createAndFill(attrs);
    const current = $to.depth ? $to.node(1) : null;
    const replaceEmpty = current?.type === schema.nodes.paragraph && current.content.size === 0;
    const after = $to.depth ? $to.after(1) : $to.pos;
    const from = replaceEmpty ? $to.before(1) : after;
    const tr = state.tr.replaceWith(from, after, node);
    if (from + node.nodeSize === tr.doc.content.size) {
      tr.insert(tr.doc.content.size, schema.nodes.paragraph.create());
    }
    if (node.isAtom) {
      const after = tr.doc.resolve(from + node.nodeSize);
      tr.setSelection(Selection.findFrom(after, 1, true) ?? Selection.near(after));
    } else {
      tr.setSelection(TextSelection.create(tr.doc, from + 2));
    }
    dispatch(tr.scrollIntoView());
    return true;
  };
}

function insertPageBreak(schema) {
  return (state, dispatch) => {
    if (!dispatch) return true;
    let transaction = state.tr.replaceSelectionWith(schema.nodes.page_break.create(), false);
    const after = transaction.selection.to;
    if (after === transaction.doc.content.size) {
      transaction = transaction.insert(after, schema.nodes.paragraph.create());
    }
    const selection = Selection.findFrom(transaction.doc.resolve(after), 1, true);
    if (selection) transaction = transaction.setSelection(selection);
    dispatch(transaction.scrollIntoView());
    return true;
  };
}

function insertHardBreak(schema) {
  return (state, dispatch) => {
    if (state.selection.$from.parent.type === schema.nodes.code_block) return false;
    if (dispatch) {
      dispatch(state.tr.replaceSelectionWith(schema.nodes.hard_break.create()).scrollIntoView());
    }
    return true;
  };
}

export function blockCommands(schema) {
  return {
    horizontalRule: () => insertNode(schema.nodes.horizontal_rule.create()),
    hardBreak: () => insertHardBreak(schema),
    pageBreak: () => insertPageBreak(schema),
    abstract: () => insertPaperBlock(schema, "abstract"),
    authors: data => insertPaperBlock(schema, "authors", { data }),
    image: (attrs) => insertNode(schema.nodes.image.create(attrs)),
    inlineMath: (value) => insertNode(schema.nodes.math_inline.create({ value })),
    blockMath: (value, meta = null) => insertNode(
      schema.nodes.math_block.create({ value, meta }),
    ),
    table(rows = 2, columns = 2, align = [], header = true) {
      const rowNodes = Array.from({ length: Math.max(1, rows) }, (_, rowIndex) => {
        const cellType = rowIndex === 0 && header ? schema.nodes.table_header : schema.nodes.table_cell;
        return schema.nodes.table_row.create(null, Fragment.fromArray(
          Array.from({ length: Math.max(1, columns) }, () => cellType.createAndFill()),
        ));
      });
      return insertTable(schema.nodes.table.create({ align, header }, rowNodes));
    },
    setTaskChecked(checked) {
      return (state, dispatch) => {
        const { $from } = state.selection;
        for (let depth = $from.depth; depth > 0; depth -= 1) {
          const node = $from.node(depth);
          if (node.type === schema.nodes.list_item) {
            if (dispatch) {
              const position = $from.before(depth);
              dispatch(state.tr.setNodeMarkup(position, undefined, {
                ...node.attrs,
                checked,
              }));
            }
            return true;
          }
        }
        return false;
      };
    },
  };
}

export function blockKeyBindings(schema) {
  const commands = blockCommands(schema);
  return {
    "Shift-Enter": commands.hardBreak(),
    "Ctrl-Enter": commands.pageBreak(),
    "Meta-Enter": commands.pageBreak(),
  };
}
