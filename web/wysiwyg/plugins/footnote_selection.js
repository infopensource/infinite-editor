import { isHistoryTransaction } from 'prosemirror-history';
import { Fragment, Slice } from 'prosemirror-model';
import { AllSelection, Plugin, Selection, SelectionRange, TextSelection } from 'prosemirror-state';

// A laid-out definition still occupies source positions, even though its DOM
// lives on an earlier physical page. Those positions are outside a body range.
function excludedSourceRanges(state, paginationKey) {
  const layout = paginationKey.getState(state);
  const notes = layout?.notes ?? [];
  const hidden = layout?.hiddenSources ?? [];
  if (!hidden.length) return notes;
  return notes.length ? [...notes, ...hidden] : hidden;
}

function inside(note, pos) {
  return note.position < pos && pos < note.endPosition;
}

function bodyCaret(doc, pos, direction, notes) {
  let caret = Selection.findFrom(doc.resolve(pos), direction, true);
  while (caret) {
    const note = notes.find(note => inside(note, caret.head));
    if (!note) return caret;
    caret = Selection.findFrom(doc.resolve(direction < 0 ? note.position : note.endPosition), direction, true);
  }
  return null;
}

function definitionStart($pos) {
  for (let depth = $pos.depth; depth > 0; depth--) {
    if ($pos.node(depth).type.name === 'footnote_definition') return $pos.before(depth);
  }
  return null;
}

export function setPageBreakCaret(state, tr, paginationKey) {
  // replaceSelectionWith may already have advanced into a note on another page.
  const next = Selection.findFrom(tr.selection.$to, 1, true);
  const definition = next && definitionStart(next.$head);
  if (definition != null && definitionStart(state.selection.$from) == null) {
    const excluded = excludedSourceRanges(state, paginationKey).map(note => ({
      position: tr.mapping.map(note.position),
      endPosition: tr.mapping.map(note.endPosition, -1),
    }));
    const body = bodyCaret(tr.doc, definition, 1, excluded);
    if (body && definitionStart(body.$head) == null) return tr.setSelection(body);
  } else if (next) {
    return tr.setSelection(next);
  }

  // Keep the new paragraph and the break in the same undo step.
  const pos = definition ?? tr.selection.to;
  tr.insert(pos, state.schema.nodes.paragraph.create());
  return tr.setSelection(TextSelection.create(tr.doc, pos + 1));
}

function omitDefinitions(fragment, identifiers, hiddenIndexes = new Set()) {
  const children = [];
  fragment.forEach((node, _offset, index) => {
    if (hiddenIndexes.has(index)) return;
    if (node.type.name === 'footnote_definition' && identifiers.has(node.attrs.identifier)) return;
    children.push(node.isLeaf ? node : node.copy(omitDefinitions(node.content, identifiers)));
  });
  return Fragment.fromArray(children);
}

class BodyTextSelection extends TextSelection {
  constructor($anchor, $head, notes) {
    super($anchor, $head);
    this.excludedFootnotes = new Set(notes.map(note => note.position));
    this.identifiers = new Set(notes.filter(note => note.kind !== 'spacer').map(note => $anchor.doc.nodeAt(note.position)?.attrs.identifier));
    const firstIndex = this.$from.index(0);
    this.hiddenIndexes = new Set(notes.filter(note => note.kind === 'spacer')
      .map(note => $anchor.doc.resolve(note.position).index(0) - firstIndex));
    const ranges = [];
    let from = Math.min($anchor.pos, $head.pos);
    const to = Math.max($anchor.pos, $head.pos);
    for (const note of notes) {
      if (from < note.position) ranges.push(new SelectionRange($anchor.doc.resolve(from), $anchor.doc.resolve(note.position)));
      from = Math.max(from, note.endPosition);
    }
    if (from < to) ranges.push(new SelectionRange($anchor.doc.resolve(from), $anchor.doc.resolve(to)));
    this.ranges = ranges;
  }

  get $from() { return this.$anchor.min(this.$head); }
  get $to() { return this.$anchor.max(this.$head); }

  eq(other) {
    return other instanceof BodyTextSelection && super.eq(other)
      && this.excludedFootnotes.size === other.excludedFootnotes.size
      && [...this.excludedFootnotes].every(pos => other.excludedFootnotes.has(pos));
  }

  content() {
    const slice = super.content();
    const content = omitDefinitions(slice.content, this.identifiers, this.hiddenIndexes);
    const open = Slice.maxOpen(content);
    return new Slice(content, Math.min(slice.openStart, open.openStart), Math.min(slice.openEnd, open.openEnd));
  }
}

function projectBodySelection(state, paginationKey) {
  const selection = state.selection;
  if (!(selection instanceof TextSelection)) return null;
  const ranges = excludedSourceRanges(state, paginationKey);
  if (selection.empty) {
    const hidden = ranges.find(note => note.kind && inside(note, selection.head));
    if (!hidden) return null;
    return bodyCaret(state.doc, hidden.position, -1, ranges) ?? bodyCaret(state.doc, hidden.endPosition, 1, ranges);
  }
  let anchor = selection.anchor;
  const hiddenAnchor = ranges.find(note => note.kind && inside(note, anchor));
  if (hiddenAnchor) {
    const direction = anchor < selection.head ? 1 : -1;
    anchor = bodyCaret(state.doc, direction < 0 ? hiddenAnchor.position : hiddenAnchor.endPosition, direction, ranges)?.head ?? selection.head;
  }
  const notes = ranges.filter(note => (note.kind || !inside(note, anchor))
    && note.position < Math.max(anchor, selection.head) && note.endPosition > Math.min(anchor, selection.head)
    && (note.kind === 'spacer' ? state.doc.nodeAt(note.position)?.type.name === 'paragraph' : state.doc.nodeAt(note.position)?.type.name === 'footnote_definition'))
    .sort((a, b) => a.position - b.position);
  if (!notes.length) return selection instanceof BodyTextSelection || anchor !== selection.anchor ? TextSelection.create(state.doc, anchor, selection.head) : null;

  // Native dragging/Shift+End may end inside a definition whose glyphs are
  // on a different page. Keep the endpoint on the visible side of that note.
  let head = selection.head;
  const endpoint = notes.find(note => inside(note, head));
  if (endpoint) {
    const direction = anchor < head ? -1 : 1;
    head = bodyCaret(state.doc, direction < 0 ? endpoint.position : endpoint.endPosition, direction, notes)?.head ?? anchor;
  }
  if (head === anchor) return TextSelection.create(state.doc, head);
  const from = Math.min(head, anchor), to = Math.max(head, anchor);
  const excluded = notes.filter(note => note.position < to && note.endPosition > from);
  if (!excluded.length) return TextSelection.create(state.doc, anchor, head);
  const projected = new BodyTextSelection(state.doc.resolve(anchor), state.doc.resolve(head), excluded);
  return projected.ranges.length ? projected : TextSelection.create(state.doc, anchor);
}

function sameNoteContent(before, after) {
  if (before === after || before.eq(after)) return true;
  if (before.type !== after.type || before.childCount !== after.childCount || before.text !== after.text) return false;
  if (before.type.name !== 'footnote_reference' && before.type.name !== 'footnote_definition' && !before.sameMarkup(after)) return false;
  if (before.marks.length !== after.marks.length || before.marks.some((mark, i) => !mark.eq(after.marks[i]))) return false;
  for (let i = 0; i < before.childCount; i++) {
    if (!sameNoteContent(before.child(i), after.child(i))) return false;
  }
  return true;
}

// Safety net for DOM-observer replacements and structural commands that use
// explicit positions instead of Selection.replace(). Never consume a note
// from a body edit merely because its source node is adjacent to the caret.
function preservesPlacedNotes(tr, state, paginationKey) {
  if (!tr.docChanged || isHistoryTransaction(tr) || tr.getMeta('addToHistory') === false) return true;
  // An explicit whole-document selection can still clear the document.
  if (state.selection instanceof AllSelection) return true;
  const notes = excludedSourceRanges(state, paginationKey);
  if (!notes.length) return true;
  const affected = new Set();
  if (state.selection instanceof BodyTextSelection) {
    for (const note of notes) if (state.selection.excludedFootnotes.has(note.position)) affected.add(note);
  }
  for (const note of paginationKey.getState(state)?.hiddenSources ?? []) {
    if (note.kind === 'definition' && inside(note, state.selection.anchor)) affected.add(note);
  }
  tr.mapping.maps.forEach((map, index) => {
    map.forEach((from, to) => {
      if (from === to) return;
      const prior = tr.mapping.slice(0, index).invert();
      const start = prior.map(from, -1), end = prior.map(to, 1);
      for (const note of notes) {
        if ((note.kind || !inside(note, state.selection.anchor)) && note.position < end && note.endPosition > start
          && (start <= note.position || end >= note.endPosition
            || (state.selection.from < note.endPosition && state.selection.to > note.position))) affected.add(note);
      }
    });
  });
  for (const note of affected) {
    const before = state.doc.nodeAt(note.position);
    if (before?.type.name !== 'footnote_definition') continue;
    const after = tr.doc.nodeAt(tr.mapping.map(note.position, 1));
    if (!after || !sameNoteContent(before, after)) return false;
  }
  return true;
}

export function footnoteSelectionPlugin(paginationKey) {
  // The next source block after a page break can be a definition displayed
  // several pages earlier. Resolve the caret in body order before scrolling.
  function deleteSelectedBreak(view) {
    const { state } = view;
    const { selection, doc } = state;
    if (view.composing || selection.node?.type.name !== 'page_break') return false;
    const excluded = excludedSourceRanges(state, paginationKey);
    const caret = bodyCaret(doc, selection.from, -1, excluded)
      ?? bodyCaret(doc, selection.to, 1, excluded);
    if (!caret) return false;
    const tr = state.tr.deleteSelection();
    view.dispatch(tr.setSelection(caret.map(tr.doc, tr.mapping)).scrollIntoView());
    return true;
  }
  return new Plugin({
    filterTransaction: (tr, state) => preservesPlacedNotes(tr, state, paginationKey),
    appendTransaction(transactions, _oldState, state) {
      if (!transactions.some(tr => tr.selectionSet || tr.docChanged || tr.getMeta(paginationKey))) return null;
      const selection = projectBodySelection(state, paginationKey);
      return selection && (selection.constructor !== state.selection.constructor || !selection.eq(state.selection))
        ? state.tr.setSelection(selection).setMeta('addToHistory', false) : null;
    },
    props: {
      handleDOMEvents: {
        beforeinput(view, event) {
          if (!['deleteContentBackward', 'deleteContentForward'].includes(event.inputType)
            || !event.cancelable || !deleteSelectedBreak(view)) return false;
          event.preventDefault();
          return true;
        },
      },
      handleTextInput(view, from, to, text) {
        const selection = view.state.selection;
        if (!(selection instanceof BodyTextSelection) || view.composing || from !== selection.from || to !== selection.to) return false;
        view.dispatch(view.state.tr.insertText(text).scrollIntoView());
        return true;
      },
      handleKeyDown(view, event) {
        if (!['Backspace', 'Delete', 'End', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return false;
        if ((event.key === 'Backspace' || event.key === 'Delete') && deleteSelectedBreak(view)) return true;
        const state = view.state;
        const notes = excludedSourceRanges(state, paginationKey).filter(note => note.kind || !inside(note, state.selection.anchor));
        if (!notes.length) return false;
        if ((event.ctrlKey || event.metaKey) && event.key === 'End') {
          const end = bodyCaret(state.doc, state.doc.content.size, -1, notes);
          if (end) {
            view.dispatch(state.tr.setSelection(event.shiftKey ? TextSelection.create(state.doc, state.selection.anchor, end.head) : end).scrollIntoView());
            return true;
          }
        }
        const arrow = event.key.startsWith('Arrow');
        const cursor = state.selection.$cursor ?? (arrow && event.shiftKey && state.selection instanceof TextSelection ? state.selection.$head : null);
        if (!cursor || (!arrow && !['Backspace', 'Delete'].includes(event.key))) return false;
        const direction = ['Backspace', 'ArrowLeft', 'ArrowUp'].includes(event.key) ? -1 : 1;
        if (direction < 0 ? cursor.parentOffset !== 0 : cursor.parentOffset !== cursor.parent.content.size) return false;
        const boundary = direction < 0 ? cursor.before() : cursor.after();
        const adjacent = notes.find(note => direction < 0 ? note.endPosition === boundary : note.position === boundary);
        if (!adjacent) return false;
        const caret = bodyCaret(state.doc, direction < 0 ? adjacent.position : adjacent.endPosition, direction, notes);
        if (caret) {
          const tr = state.tr;
          // A Backspace on a blank body paragraph should remove that visible
          // paragraph, even when a floating definition precedes it in source.
          if (event.key === 'Backspace' && cursor.parent.type.name === 'paragraph' && !cursor.parent.content.size) {
            const parent = cursor.node(cursor.depth - 1);
            const index = cursor.index(cursor.depth - 1);
            if (parent.canReplace(index, index + 1)) tr.delete(cursor.before(), cursor.after());
          }
          const next = arrow && event.shiftKey ? TextSelection.create(tr.doc, state.selection.anchor, caret.head) : caret.map(tr.doc, tr.mapping);
          view.dispatch(tr.setSelection(next).scrollIntoView());
        }
        return true;
      },
    },
  });
}
