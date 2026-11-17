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
    state.doc.nodesBetween(state.selection.from, state.selection.to, (node, position) => {
      const attribute = alignmentAttribute(node);
      if (!attribute) return;
      applicable = true;
      if (node.attrs[attribute] !== value) transaction.setNodeMarkup(position, undefined, { ...node.attrs, [attribute]: value });
      return false;
    });
    if (dispatch && transaction.docChanged) dispatch(transaction.scrollIntoView());
    return applicable;
  };
}

export function selectionAlignments(state) {
  const values = new Set();
  state.doc.nodesBetween(state.selection.from, state.selection.to, node => {
    const attribute = alignmentAttribute(node);
    if (!attribute) return;
    values.add(node.attrs[attribute] ?? 'left');
    return false;
  });
  return values;
}
