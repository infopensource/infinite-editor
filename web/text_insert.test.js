import assert from "node:assert/strict";
import test from "node:test";
import { TextSelection } from "prosemirror-state";
import { createEditorState } from "./wysiwyg/editor.js";
import { remarkReferenceBackend as backend } from "./wysiwyg/markdown/backend.js";
import { markdownFromDocument } from "./wysiwyg/markdown/serializer.js";
import { richInsertContext, richInsertTransaction, sourceInsertContext, sourceInsertSpec } from "./wysiwyg/text_insert.js";

function select(markdown, from, to = from) {
  const state = createEditorState(markdown, { backend });
  return state.apply(state.tr.setSelection(TextSelection.create(state.doc, from, to)));
}

test("notes preserve the selection and share definitions across modes", () => {
  const state = select("甲乙丙", 1, 3);
  const { target, next } = richInsertContext(state, false, "甲乙丙");
  const tr = richInsertTransaction(state, target, { id: "f" + next, text: "文献\n第 2 页" });
  assert.equal(tr.selection.from, 4);
  const md = markdownFromDocument(tr.doc);
  assert.equal(md, "甲乙[^f1]丙\n\n[^f1]: 文献  \n    第 2 页");
  const reuse = sourceInsertContext(md, { from: 0, to: 1 }, false);
  assert.equal(reuse.next, 2);
  assert.deepEqual(reuse.notes, [{ id: "f1", kind: "footnote", label: "1", summary: "文献 第 2 页" }]);
  assert.deepEqual(sourceInsertSpec(md, reuse.target, { id: "f1" }).changes, [{ from: 1, insert: "[^f1]" }]);
});

test("unresolved markers reserve numbers and code examples are not reusable definitions", () => {
  const md = "正文[^1]\n\n[^e2]: 已有\n\n~~~\n[^example]: 示例\n~~~";
  const { notes, next } = sourceInsertContext(md, { from: 0, to: 2 }, false);
  assert.equal(next, 3);
  assert.deepEqual(notes.map(n => n.id), ["e2"]);
  assert.ok(sourceInsertContext(md, { from: md.length - 5, to: md.length - 5 }, false).error);
});

test("code insertion places the cursor inside the block at both paragraph edges and in the middle", () => {
  for (const [from, to] of [[1, 1], [1, 4], [2, 2], [2, 3], [4, 4]]) {
    const state = select("abc", from, to);
    const { target, text } = richInsertContext(state, true, "abc");
    assert.equal(text, "abc".slice(from - 1, to - 1));
    const tr = richInsertTransaction(state, target, { text, language: "rust" });
    assert.equal(tr.selection.$from.parent.type.name, "code_block");
    assert.equal(tr.doc.textContent, "abc");
    const updated = state.apply(tr);
    const context = richInsertContext(updated, true, "");
    assert.equal(context.editing, true);
    assert.equal(context.language, "rust");
    const unwrapped = richInsertTransaction(updated, context.target, { unwrap: true, text });
    assert.equal(unwrapped.selection.$from.parent.type.name, "paragraph");
    assert.equal(unwrapped.doc.textContent, "abc");
  }
});

test("editing a source fence preserves indentation, blank lines, and nested backticks", () => {
  const md = "前\n\n~~~js\n  hello\n\n~~~\n\n后";
  const context = sourceInsertContext(md, { from: 10, to: 10 }, true);
  assert.equal(context.text, "  hello\n");
  assert.equal(context.language, "js");
  const payload = { language: "rust", text: "  ```\n" };
  const { changes, selection } = sourceInsertSpec(md, context.target, payload);
  const result = md.slice(0, changes.from) + changes.insert + md.slice(changes.to);
  assert.equal(result, "前\n\n````rust\n  ```\n\n````\n\n后");
  assert.equal(result.slice(selection.anchor), "\n````\n\n后");
});

test("note picker labels follow first citation order and keep stable link targets", () => {
  const md = "甲[^f1]乙[^f3]丙[^f2]丁[^f1]\n\n[^f1]: A\n\n[^f2]: B\n\n[^f3]: C";
  for (const context of [sourceInsertContext(md, { from: 0, to: 0 }, false), richInsertContext(select(md, 1), false, md)]) {
    assert.deepEqual(Object.fromEntries(context.notes.map(note => [note.id, note.label])), { f1: "1", f2: "3", f3: "2" });
    assert.deepEqual(context.notes.map(note => note.id), ["f1", "f3", "f2"]);
    assert.equal(context.next, 4);
  }
});

test("manual citations preserve mixed emphasis and line breaks through both insert paths", () => {
  const payload = { id: "f1", text: "1. Mill, *On Liberty* (1859) **ch 1**, ***para 9***.\n见 ~~旧版~~ 第 2 页。" };
  const state = select("正文", 3);
  const tr = richInsertTransaction(state, richInsertContext(state, false, "正文").target, payload);
  const md = markdownFromDocument(tr.doc);
  const { changes } = sourceInsertSpec("正文", { to: 2 }, payload);
  assert.equal("正文" + changes[0].insert, md);
  const reopened = createEditorState(md, { backend }).doc;
  assert.ok(reopened.eq(tr.doc));
  const marks = {};
  reopened.lastChild.descendants(node => {
    if (node.isText) marks[node.text] = node.marks.map(mark => mark.type.name);
  });
  assert.deepEqual(marks["On Liberty"], ["em"]);
  assert.deepEqual(marks["ch 1"], ["strong"]);
  assert.deepEqual(marks["para 9"], ["em", "strong"]);
  assert.deepEqual(marks["旧版"], ["strike"]);
  assert.deepEqual(marks[" (1859) "], []);
});

test("reuse resolves legacy notes by document default and keeps explicit types in both views", () => {
  const md = "正文[^1][^f2][^e3]\n\n[^1]: 普通\n\n[^f2]: 脚注\n\n[^e3]: 尾注";
  for (const kind of ["footnote", "endnote"]) {
    for (const context of [sourceInsertContext(md, { from: 0, to: 0 }, false, kind), richInsertContext(select(md, 1), false, md, kind)]) {
      assert.deepEqual(Object.fromEntries(context.notes.map(n => [n.id, n.kind])), { 1: kind, f2: "footnote", e3: "endnote" });
    }
  }
});
