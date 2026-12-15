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
  assert.deepEqual(reuse.notes, [{ id: "f1", label: "[1]", summary: "文献 第 2 页" }]);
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
