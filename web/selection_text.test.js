import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { AllSelection, NodeSelection, TextSelection } from "prosemirror-state";
import { selectedVisibleText } from "./selection_text.js";
import { createEditorState } from "./wysiwyg/editor.js";

// Rust independently asserts that each document and extracted text has the
// fixture's expected count, so this covers the full selection-to-counter contract.
const documents = JSON.parse(readFileSync(new URL("../tests/fixtures/word_count_documents.json", import.meta.url)));
for (const { markdown, text } of documents) {
  test(`selected text preserves content and boundaries: ${markdown}`, () => {
    const state = createEditorState(markdown);
    const selected = state.apply(state.tr.setSelection(new AllSelection(state.doc)));
    assert.equal(selectedVisibleText(selected), text);
  });
}

test("selected text clips partial words and uses UTF-16 selection offsets", () => {
  const state = createEditorState("Hello world 中文𠮷");
  assert.equal(selectedVisibleText(state), null);
  for (const [from, to, expected] of [[2, 9, "ello wo"], [13, 15, "中文"], [15, 17, "𠮷"]]) {
    const selected = state.apply(state.tr.setSelection(TextSelection.create(state.doc, from, to)));
    assert.equal(selectedVisibleText(selected), expected);
  }
});

test("selected image sends only alt text", () => {
  const state = createEditorState("before ![hello 世界](view.png) after");
  const selected = state.apply(state.tr.setSelection(NodeSelection.create(state.doc, 8)));
  assert.equal(selectedVisibleText(selected), "hello 世界");
});

test("selected punctuation is preserved", () => {
  const state = createEditorState("你好，世界！");
  const selected = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 3, 4)));
  assert.equal(selectedVisibleText(selected), "，");
});

test("a whitespace-only selection remains selected", () => {
  const state = createEditorState("甲   乙");
  const selected = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 2, 5)));
  assert.equal(selectedVisibleText(selected), "");
});

test("selected literal Markdown syntax is sent as plain text", () => {
  const state = createEditorState("`**literal** ![image](url)`");
  const selected = state.apply(state.tr.setSelection(new AllSelection(state.doc)));
  assert.equal(selectedVisibleText(selected), "**literal** ![image](url)");
});
