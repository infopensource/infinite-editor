import { TextSelection } from "prosemirror-state";
import { noteLabel, noteReferencePattern } from "../notes.js";
import { parseTree } from "./markdown/backend.js";
import { markdownFromDocument } from "./markdown/serializer.js";
import { wysiwygSchema as schema } from "./schema.js";

const nodes = schema.nodes;

function noteChoices(markdown, notes) {
  // Reserve unresolved references too. A new definition must not bind unrelated text.
  const used = new Set();
  for (const [, id] of markdown.matchAll(noteReferencePattern)) {
    const number = /^(?:\\?f|e)?(\d+)$/iu.exec(id)?.[1];
    if (number) used.add(Number(number));
  }
  let next = 1;
  while (used.has(next)) next++;
  return {
    next,
    notes: Array.from(notes, ([id, text]) => ({
      id, label: noteLabel(id), summary: text.replace(/\s+/gu, " ").trim().slice(0, 80),
    })),
  };
}

export function richInsertContext(state, code, markdown) {
  const { from, to, $from, $to } = state.selection;
  const target = { from, to, code };
  if (code) {
    if ($from.sameParent($to) && $from.parent.type === nodes.code_block) {
      return { target, editing: true, language: $from.parent.attrs.params, text: $from.parent.textContent };
    }
    let hasObjects = false;
    state.doc.nodesBetween(from, to, node => {
      if (node.isAtom && !node.isText && node.type !== nodes.hard_break) hasObjects = true;
    });
    if (hasObjects) return { error: "选区内包含非文本内容，请只选择要转为代码的文字。" };
    return { target, text: state.doc.textBetween(from, to, "\n", "\n") };
  }
  if (!$to.parent.canReplaceWith($to.index(), $to.index(), nodes.footnote_reference)) {
    return { error: "请将光标放在正文中插入引注。" };
  }
  const notes = new Map();
  state.doc.descendants(node => {
    if (node.type === nodes.footnote_definition) notes.set(node.attrs.identifier, node.textContent);
  });
  return { target, ...noteChoices(markdown, notes) };
}

export function sourceInsertContext(markdown, { from, to }, code) {
  const target = { from, to, code };
  const notes = new Map();
  let block;
  let inCode = false;
  function visit(node, parent) {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (node.type === "footnoteDefinition") {
      notes.set(node.identifier, markdown.slice(start, end).replace(/^\[\^.*?\]:\s*/u, ""));
    }
    if (node.type === "code" && start <= from && to <= end) {
      inCode = true;
      if (parent.type === "root") block = node;
    }
    if (node.type === "inlineCode" && start < to && to < end) inCode = true;
    for (const child of node.children ?? []) visit(child, node);
  }
  visit(parseTree(markdown));
  if (!code) {
    if (inCode) return { error: "请将光标移到代码以外的正文中插入引注。" };
    return { target, ...noteChoices(markdown, notes) };
  }
  if (block) {
    target.start = markdown.lastIndexOf("\n", block.position.start.offset - 1) + 1;
    target.end = block.position.end.offset;
    return { target, editing: true, text: block.value, language: [block.lang, block.meta].filter(Boolean).join(" ") };
  }
  if (inCode) return { error: "请在所见即所得视图中编辑嵌套代码块，或直接修改源码。" };
  return { target, text: markdown.slice(from, to) };
}

function paragraph(text) {
  const content = [];
  for (const [index, line] of text.split("\n").entries()) {
    if (index) content.push(nodes.hard_break.create());
    if (line) content.push(schema.text(line));
  }
  return nodes.paragraph.create(null, content);
}

function definition({ id, text }) {
  return nodes.footnote_definition.create({ identifier: id }, paragraph(text));
}

function codeBlock({ language, text, unwrap }) {
  if (unwrap) return paragraph(text);
  return nodes.code_block.create({ params: language }, text ? schema.text(text) : null);
}

export function richInsertTransaction(state, target, payload) {
  const { from, to, $from, $to } = state.selection;
  if (from !== target.from || to !== target.to) return null;
  const tr = state.tr.setMeta("infinite-structural-command", true);
  if (!target.code) {
    if (!$to.parent.canReplaceWith($to.index(), $to.index(), nodes.footnote_reference)) return null;
    tr.insert(to, nodes.footnote_reference.create({ identifier: payload.id }));
    if (payload.text) tr.insert(tr.doc.content.size, definition(payload));
    return tr.setSelection(TextSelection.create(tr.doc, to + 1));
  }
  const block = codeBlock(payload);
  if ($from.sameParent($to) && $from.parent.type === nodes.code_block) {
    tr.replaceWith($from.before(), $from.after(), block);
  } else {
    tr.replaceSelectionWith(block, false);
  }
  // A block inserted mid-paragraph splits the paragraph. Locate it in the
  // replaced range rather than assuming a fixed offset at either boundary.
  let cursor;
  tr.mapping.maps.at(-1)?.forEach((_from, _to, start, end) => {
    tr.doc.nodesBetween(start, end, (node, pos) => {
      if (node === block) cursor = pos + 1 + block.content.size;
    });
  });
  return cursor == null ? null : tr.setSelection(TextSelection.create(tr.doc, cursor));
}

export function sourceInsertSpec(markdown, target, payload) {
  const serialize = node => markdownFromDocument(nodes.doc.create(null, node));
  if (!target.code) {
    const marker = "[^" + payload.id + "]";
    const changes = [{ from: target.to, insert: marker }];
    if (payload.text) {
      const suffix = "\n\n" + serialize(definition(payload));
      if (target.to === markdown.length) changes[0].insert += suffix;
      else changes.push({ from: markdown.length, insert: suffix });
    }
    return { changes, selection: { anchor: target.to + marker.length } };
  }
  const from = target.start ?? target.from;
  const to = target.end ?? target.to;
  const before = markdown.slice(0, from);
  const after = markdown.slice(to);
  const prefix = target.start != null || !before || before.endsWith("\n\n") ? "" : before.endsWith("\n") ? "\n" : "\n\n";
  const suffix = target.end != null || !after || after.startsWith("\n\n") ? "" : after.startsWith("\n") ? "\n" : "\n\n";
  const value = serialize(codeBlock(payload));
  const insert = prefix + value + suffix;
  const offset = payload.unwrap ? value.length : value.lastIndexOf("\n");
  return { changes: { from, to, insert }, selection: { anchor: from + prefix.length + offset } };
}
