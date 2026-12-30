import { isHistoryTransaction } from "prosemirror-history";
import { Fragment } from "prosemirror-model";
import { Plugin, Selection } from "prosemirror-state";
import { Step, StepMap, StepResult } from "prosemirror-transform";
import { defaultNoteKind, footnoteNumbers } from "../notes.js";

function isFootnoteNode(node) {
  return node.type.name === "footnote_reference" || node.type.name === "footnote_definition";
}

function rewriteIdentifiers(node, pos, changes) {
  let children;
  node.forEach((child, offset, index) => {
    const updated = rewriteIdentifiers(child, pos + offset + 1, changes);
    if (!children && updated !== child) {
      children = [];
      for (let i = 0; i < index; i++) children.push(node.child(i));
    }
    if (children) children.push(updated);
  });
  const content = children ? Fragment.fromArray(children) : node.content;
  if (changes.has(pos) && isFootnoteNode(node)) {
    const identifier = changes.get(pos);
    changes.delete(pos);
    if (identifier !== node.attrs.identifier) {
      return node.type.create({ ...node.attrs, identifier }, content, node.marks);
    }
  }
  return node.copy(content);
}

// Rebuild each affected parent once, retaining the identity of unrelated nodes.
// Like AttrStep, changing an identifier does not move any document positions.
class FootnoteIdentifierStep extends Step {
  constructor(changes) {
    super();
    this.changes = changes;
  }

  apply(doc) {
    const remaining = new Map(this.changes);
    const updated = rewriteIdentifiers(doc, -1, remaining);
    return remaining.size ? StepResult.fail("Missing footnote at identifier step position") : StepResult.ok(updated);
  }

  getMap() {
    return StepMap.empty;
  }

  invert(doc) {
    const inverse = new Map();
    doc.descendants((node, pos) => {
      if (this.changes.has(pos) && isFootnoteNode(node)) inverse.set(pos, node.attrs.identifier);
    });
    return new FootnoteIdentifierStep(inverse);
  }

  map(mapping) {
    const changes = new Map();
    for (const [pos, identifier] of this.changes) {
      const mapped = mapping.mapResult(pos, 1);
      if (!mapped.deletedAfter) changes.set(mapped.pos, identifier);
    }
    return changes.size ? new FootnoteIdentifierStep(changes) : null;
  }

  toJSON() {
    return { stepType: "infinite-footnote-identifiers", changes: [...this.changes] };
  }

  static fromJSON(_schema, json) {
    if (!Array.isArray(json.changes) || json.changes.some(entry => !Array.isArray(entry)
      || entry.length !== 2 || !Number.isSafeInteger(entry[0]) || entry[0] < 0 || typeof entry[1] !== "string")) {
      throw new RangeError("Invalid footnote identifier changes");
    }
    return new FootnoteIdentifierStep(new Map(json.changes));
  }
}

Step.jsonID("infinite-footnote-identifiers", FootnoteIdentifierStep);

function collectFootnotes(doc, kind) {
  const definitions = new Set();
  const firstReferences = new Map();
  const identifiers = new Set();
  let noteEnd = 0;
  doc.descendants((node, pos) => {
    const id = node.attrs.identifier;
    if (node.type.name === "footnote_definition") {
      definitions.add(id);
      identifiers.add(id);
      noteEnd = Math.max(noteEnd, pos + node.nodeSize);
    } else if (node.type.name === "footnote_reference") {
      identifiers.add(id);
      if (pos >= noteEnd && !firstReferences.has(id)) firstReferences.set(id, pos);
    }
  });
  return { numbers: footnoteNumbers(firstReferences.keys(), definitions, kind), firstReferences, identifiers };
}

function renumberFootnotes(tr, { numbers, identifiers }, insertionNumber) {
  const renames = new Map();
  for (const [id, label] of numbers) {
    const number = Number(label);
    const prefix = /^f/iu.test(id) ? "f" : "";
    renames.set(id, prefix + (insertionNumber != null && number >= insertionNumber ? number + 1 : number));
  }

  // Keep unreferenced notes available for reuse without occupying a live number.
  const assigned = new Set(renames.values());
  if (insertionNumber != null) assigned.add(`f${insertionNumber}`);
  const used = new Set(assigned);
  for (const id of identifiers) if (!renames.has(id)) used.add(id);
  let spare = numbers.size + (insertionNumber != null ? 2 : 1);
  for (const id of identifiers) {
    if (renames.has(id) || !assigned.has(id)) continue;
    const prefix = /^f/iu.test(id) ? "f" : "";
    while (used.has(prefix + spare)) spare++;
    const replacement = prefix + spare++;
    used.add(replacement);
    renames.set(id, replacement);
  }

  const changes = new Map();
  tr.doc.descendants((node, pos) => {
    if (!isFootnoteNode(node)) return;
    const id = renames.get(node.attrs.identifier);
    if (id && id !== node.attrs.identifier) changes.set(pos, id);
  });
  if (changes.size) tr.step(new FootnoteIdentifierStep(changes));
}

export function renumberForFootnoteInsertion(tr, position, kind) {
  const resolved = tr.doc.resolve(position);
  for (let depth = 1; depth <= resolved.depth; depth++) {
    if (resolved.node(depth).type.name === "footnote_definition") return null;
  }
  const notes = collectFootnotes(tr.doc, kind);
  let next = 1;
  for (const id of notes.numbers.keys()) {
    if (notes.firstReferences.get(id) < position) next++;
  }
  renumberFootnotes(tr, notes, next);
  return `f${next}`;
}

export function renumberChangedFootnotes(tr, previousDoc, kind) {
  const before = [...collectFootnotes(previousDoc, kind).numbers.keys()];
  const notes = collectFootnotes(tr.doc, kind);
  const after = [...notes.numbers.keys()];
  if (before.length === after.length && before.every((id, index) => id === after[index])) return;
  renumberFootnotes(tr, notes);
}

function removesFootnoteNode(tr) {
  return tr.mapping.maps.some((map, index) => {
    let removed = false;
    map.forEach((from, to) => {
      if (from === to || removed) return;
      tr.docs[index].nodesBetween(from, to, (node, pos) => {
        if (isFootnoteNode(node) && pos >= from && pos + node.nodeSize <= to) removed = true;
        return !removed;
      });
    });
    return removed;
  });
}

export function footnoteDeletionPlugin(fallbackKind = "endnote") {
  let element;
  return new Plugin({
    view(view) {
      element = view.dom;
      return { destroy() { element = null; } };
    },
    appendTransaction(transactions, oldState, newState) {
      // History restores the exact previous identifiers, including legacy numbering.
      if (transactions.some(tr => isHistoryTransaction(tr) || (tr.docChanged && tr.getMeta("addToHistory") === false))) return null;
      if (!transactions.some(removesFootnoteNode)) return null;
      const kind = element ? defaultNoteKind(element) : fallbackKind;
      const tr = newState.tr;
      renumberChangedFootnotes(tr, oldState.doc, kind);
      if (!tr.docChanged) return null;
      return tr.setSelection(Selection.fromJSON(tr.doc, newState.selection.toJSON())).setStoredMarks(newState.storedMarks);
    },
  });
}
