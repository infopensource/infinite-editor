function leafText(node) {
  switch (node.type.name) {
    case "image":
      return node.attrs.alt ?? "";
    case "math_inline":
    case "math_block":
      return node.attrs.value ?? "";
    case "opaque_inline":
    case "opaque_block":
      return node.attrs.source ?? "";
    default:
      return null;
  }
}

const isTableCell = node => node.type.name === "table_cell" || node.type.name === "table_header";

/** Extract visible selected content for the shared Rust counting engine. */
export function selectedVisibleText(state) {
  if (state.selection.forEachCell) {
    const text = [];
    state.selection.forEachCell(node => text.push(node.textBetween(0, node.content.size, "\n", leaf => (
      leaf.type.name === "hard_break" ? "\n" : leafText(leaf)
    ))));
    return text.join('\n').trim();
  }
  const { ranges, empty } = state.selection;
  if (empty) return null;

  const chunks = [];
  for (const { $from, $to } of ranges) {
    const from = $from.pos, to = $to.pos;
    state.doc.nodesBetween(from, to, (node, position) => {
      // Cell content has its own blocks, which already supply the boundary.
      if (node.isBlock && !isTableCell(node)) chunks.push("\n");
      if (node.isText) {
        const start = Math.max(0, from - position);
        const end = Math.min(node.text.length, to - position);
        chunks.push(node.text.slice(start, end));
      } else if (node.isLeaf && from <= position && to >= position + node.nodeSize) {
        const text = leafText(node);
        if (text !== null) chunks.push("\n", text, "\n");
        else if (node.type.name === "hard_break") chunks.push("\n");
      }
    });
  }
  return chunks.join("").trim();
}
