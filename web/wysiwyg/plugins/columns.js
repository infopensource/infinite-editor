// Ordinary pagination assumes increasing line y-coordinates. Newspaper pages
// instead balance two columns between successive full-width gap widgets.
export async function columnLayout(view, contentHeight, chrome, checkpoint) {
  const probe = view.dom.cloneNode(false);
  probe.inert = true;
  view.dom.after(probe);
  const boundaries = [];
  const height = () => probe.getBoundingClientRect().height;
  const finish = (position, kind = "automatic") => {
    boundaries.push({
      position, kind, height: Math.max(0, contentHeight - height()) + chrome,
      pageIndex: boundaries.length, noteReserve: true,
    });
    probe.replaceChildren();
    probe.classList.add("column-continuation");
  };

  // Fill the remaining space before considering a whole-block move. In
  // particular, a long opening paragraph must not orphan the article title.
  async function splitParagraph(node, pos, block) {
    const offsets = [];
    for (const part of new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(node.textContent)) {
      if (part.index) offsets.push(part.index);
    }
    let start = 0;
    const part = stop => {
      const range = document.createRange();
      const from = view.domAtPos(pos + 1 + start, 1);
      const to = view.domAtPos(pos + 1 + stop, -1);
      range.setStart(from.node, from.offset);
      range.setEnd(to.node, to.offset);
      block.replaceChildren(range.cloneContents());
    };
    while (height() > contentHeight) {
      await checkpoint();
      let lo = 0, hi = offsets.length - 1, best = start;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (offsets[mid] <= start) { lo = mid + 1; continue; }
        part(offsets[mid]);
        if (height() > contentHeight) hi = mid - 1;
        else { best = offsets[mid]; lo = mid + 1; }
      }
      if (best === start) { part(node.content.size); break; }
      part(best);
      finish(pos + 1 + best);
      start = best;
      part(node.content.size);
      probe.append(block);
    }
  }

  try {
    let pos = 0;
    for (let index = 0; index < view.state.doc.childCount; index++) {
      await checkpoint();
      const node = view.state.doc.child(index);
      const block = view.nodeDOM(pos).cloneNode(true);
      const canSplit = node.type.name === "paragraph" && node.content.size === node.textContent.length;
      probe.append(block);
      if (height() > contentHeight && canSplit) await splitParagraph(node, pos, block);
      if (height() > contentHeight && block.previousElementSibling) {
        const previous = block.previousElementSibling;
        block.remove();
        if (previous.matches("h2,h3,h4,h5,h6") && previous.previousElementSibling) {
          previous.remove();
          finish(pos - view.state.doc.child(index - 1).nodeSize);
          probe.append(previous);
        } else {
          finish(pos);
        }
        probe.append(block);
        if (height() > contentHeight && canSplit) await splitParagraph(node, pos, block);
      }
      pos += node.nodeSize;
      if (node.type.name === "page_break") finish(pos, "explicit");
    }
    return { boundaries, notePageStride: contentHeight + chrome, tailHeight: Math.max(0, contentHeight - height()) };
  } finally {
    probe.remove();
  }
}
