import { Plugin, TextSelection } from 'prosemirror-state';

// Paper padding is outside the editable DOM. Capture its clicks as well as
// clicks in the editor's minimum-height area before native table hit testing.
export function endOfDocumentPlugin(paginationKey) {
  return new Plugin({
    view(view) {
      const paper = view.dom.closest('.infinite-pm-page') ?? view.dom;
      const onMouseDown = event => {
        if (event.defaultPrevented || event.button !== 0 || event.shiftKey
          || event.ctrlKey || event.metaKey || event.altKey || view.composing || !view.editable) return;
        // Only blank paper/editor containers, never cells, furniture or controls.
        if (event.target !== paper && event.target !== view.dom
          && event.target !== view.dom.parentElement) return;
        const { doc, schema } = view.state;
        const layout = paginationKey?.getState(view.state);
        const placed = new Set([...(layout?.notes ?? []), ...(layout?.hiddenSources ?? [])].map(note => note.position));
        let last, lastPos, lastIndex;
        doc.forEach((node, pos, index) => {
          if (placed.has(pos) && (node.type.name === 'footnote_definition' || node.type.name === 'paragraph')) return;
          last = node;
          lastPos = pos;
          lastIndex = index;
        });
        if (!last) {
          const paragraph = schema.nodes.paragraph.createAndFill();
          if (!paragraph || !doc.canReplaceWith(0, 0, paragraph.type)) return;
          event.preventDefault();
          const tr = view.state.tr.insert(0, paragraph);
          view.dispatch(tr.setSelection(TextSelection.create(tr.doc, 1)).scrollIntoView());
          view.focus();
          return;
        }
        const lastDOM = view.nodeDOM(lastPos);
        if (!(lastDOM instanceof HTMLElement)) return;
        const bounds = lastDOM.getBoundingClientRect();
        const content = view.dom.getBoundingClientRect();
        if (event.clientY <= bounds.bottom || event.clientX < content.left
          || event.clientX > content.right) return;
        let tr = view.state.tr;
        if (!last.isTextblock) {
          const paragraph = schema.nodes.paragraph.createAndFill();
          if (!paragraph || !doc.canReplaceWith(lastIndex + 1, lastIndex + 1, paragraph.type)) return;
          const end = lastPos + last.nodeSize;
          tr = tr.insert(end, paragraph);
          tr.setSelection(TextSelection.create(tr.doc, end + 1));
        } else {
          tr.setSelection(TextSelection.create(doc, lastPos + last.nodeSize - 1));
        }
        event.preventDefault();
        view.dispatch(tr.scrollIntoView());
        view.focus();
      };
      paper.addEventListener('mousedown', onMouseDown, true);
      return { destroy() { paper.removeEventListener('mousedown', onMouseDown, true); } };
    },
  });
}
