const ALIGNMENTS = new Set(['left', 'center', 'right', 'justify']);
const PARAGRAPHS = new Set(['paragraph', 'heading']);
const CELLS = new Set(['table_cell', 'table_header']);

export function alignmentAttribute(node) {
  if (PARAGRAPHS.has(node.type.name)) return 'textAlign';
  if (CELLS.has(node.type.name)) return 'align';
  return null;
}

export function setTextAlignment(value) {
  return (state, dispatch) => {
    if (!ALIGNMENTS.has(value)) return false;
    const transaction = state.tr;
    let applicable = false;
    const apply = (node, position) => {
      if (state.selection.excludedFootnotes?.has(position)) return false;
      const attribute = alignmentAttribute(node);
      if (!attribute) return;
      applicable = true;
      if (node.attrs[attribute] !== value) transaction.setNodeMarkup(position, undefined, { ...node.attrs, [attribute]: value });
      return false;
    };
    if (state.selection.forEachCell) state.selection.forEachCell(apply);
    else state.doc.nodesBetween(state.selection.from, state.selection.to, apply);
    if (dispatch && transaction.docChanged) dispatch(transaction.scrollIntoView());
    return applicable;
  };
}

export function selectionAlignments(state, defaultAlignment = () => "left") {
  const values = new Set();
  const collect = (node, position) => {
    if (state.selection.excludedFootnotes?.has(position)) return false;
    const attribute = alignmentAttribute(node);
    if (!attribute) return;
    values.add(node.attrs[attribute] ?? defaultAlignment(position));
    return false;
  };
  if (state.selection.forEachCell) state.selection.forEachCell(collect);
  else state.doc.nodesBetween(state.selection.from, state.selection.to, collect);
  return values;
}
