import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { JSDOM } from "jsdom";
import { redo, undo } from "prosemirror-history";
import { NodeSelection, TextSelection } from "prosemirror-state";
import { blockCommands } from "./wysiwyg/commands/blocks.js";
import { listCommands } from "./wysiwyg/commands/lists.js";
import { toolbarCommands, fontFormattingCommand } from "./wysiwyg/commands/toolbar.js";
import { installWysiwygBridge, WysiwygBridgeSession } from "./wysiwyg/bridge.js";
import { remarkReferenceBackend } from "./wysiwyg/markdown/backend.js";
import { MarkdownPositionMapper } from "./wysiwyg/markdown/position_mapper.js";
import { selectedVisibleText } from "./selection_text.js";
import {
  calculatePaginationBoundaries,
  calculatePaginationLayout,
  paginationKey,
  pageStatusAtPosition,
  setPaginationBoundaries,
} from "./wysiwyg/plugins/pagination.js";
import {
  MinimalWysiwygEditor,
  createEditorState,
  parseMarkdown,
  serializeMarkdown,
  wysiwygSchema,
} from "./wysiwyg/editor.js";

const dom = new JSDOM('<!doctype html><div id="host"></div>', {
  pretendToBeVisual: true,
});

globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.navigator = dom.window.navigator;
globalThis.Node = dom.window.Node;
globalThis.NodeFilter = dom.window.NodeFilter;
globalThis.HTMLElement = dom.window.HTMLElement;
globalThis.Element = dom.window.Element;
globalThis.MutationObserver = dom.window.MutationObserver;
globalThis.DOMParser = dom.window.DOMParser;
globalThis.Event = dom.window.Event;
globalThis.KeyboardEvent = dom.window.KeyboardEvent;
globalThis.CompositionEvent = dom.window.CompositionEvent;
globalThis.InputEvent = dom.window.InputEvent;
globalThis.CustomEvent = dom.window.CustomEvent;
globalThis.getComputedStyle = dom.window.getComputedStyle;
globalThis.innerHeight = dom.window.innerHeight;
globalThis.requestAnimationFrame = dom.window.requestAnimationFrame.bind(dom.window);
globalThis.cancelAnimationFrame = dom.window.cancelAnimationFrame.bind(dom.window);

if (!dom.window.Range.prototype.getClientRects) {
  dom.window.Range.prototype.getClientRects = () => [];
}
if (!dom.window.Range.prototype.getBoundingClientRect) {
  dom.window.Range.prototype.getBoundingClientRect = () => new dom.window.DOMRect();
}

const nestedListMarkdown = `1. A
   1. A.1
      1. A.1.1
      2. A.1.2
   2. A.2
2. B`;

let activeEditor = null;

test.beforeEach(() => {
  activeEditor?.destroy();
  activeEditor = null;
  document.body.innerHTML = '<div id="host"></div>';
});

test.after(() => {
  activeEditor?.destroy();
  dom.window.close();
});

function textPosition(documentNode, text, offset = 0) {
  let found = null;
  documentNode.descendants((node, position) => {
    if (found === null && node.isText && node.text === text) {
      found = position + offset;
    }
  });
  assert.notEqual(found, null, `找不到文本节点：${text}`);
  return found;
}

function listItemPosition(documentNode, label) {
  let found = null;
  documentNode.descendants((node, position) => {
    if (
      found === null
      && node.type.name === "list_item"
      && node.firstChild?.textContent === label
    ) {
      found = position;
    }
  });
  assert.notEqual(found, null, `找不到列表项：${label}`);
  return found;
}

function nodePosition(documentNode, typeName, predicate = () => true) {
  let found = null;
  documentNode.descendants((node, position) => {
    if (found === null && node.type.name === typeName && predicate(node)) found = position;
  });
  assert.notEqual(found, null, `找不到节点：${typeName}`);
  return found;
}

function listDepth(documentNode, label) {
  const resolved = documentNode.resolve(listItemPosition(documentNode, label) + 1);
  let depth = 0;
  for (let index = 0; index <= resolved.depth; index += 1) {
    if (["bullet_list", "ordered_list"].includes(resolved.node(index).type.name)) {
      depth += 1;
    }
  }
  return depth;
}

function selectionListDepth(state) {
  let depth = 0;
  for (let index = 0; index <= state.selection.$from.depth; index += 1) {
    if (["bullet_list", "ordered_list"].includes(state.selection.$from.node(index).type.name)) {
      depth += 1;
    }
  }
  return depth;
}

test("selected visible text excludes surrounding rich-text content", () => {
  const state = createEditorState("前 **选 中** ![图 片](view.png) $x + y$ 后");
  const from = textPosition(state.doc, "选 中");
  const mathPosition = nodePosition(state.doc, "math_inline");
  const selection = TextSelection.create(state.doc, from, mathPosition + 1);

  assert.equal(selectedVisibleText(state.apply(state.tr.setSelection(selection))), "选 中 \n图 片\n \nx + y");
  assert.equal(selectedVisibleText(state), null);
});

test("rich-text selection status is debounced independently of document snapshots", async () => {
  const statuses = [];
  const session = new WysiwygBridgeSession({
    host: document.getElementById("host"),
    ast: remarkReferenceBackend.parse("甲 乙 丙"),
    markdown: "甲 乙 丙",
    documentRevision: 1,
    onSelectionChange: (status) => statuses.push(status),
  });
  activeEditor = session.editor;
  const from = textPosition(session.editor.state.doc, "甲 乙 丙");
  session.editor.view.dispatch(session.editor.state.tr.setSelection(
    TextSelection.create(session.editor.state.doc, from, from + 3),
  ));

  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.deepEqual(statuses, [{ selected: true, text: "甲 乙" }]);
});

test("rich-text selection sends visible text to the shared counting engine", () => {
  const statuses = [];
  const markdown = "Hello, 世界! next";
  const session = new WysiwygBridgeSession({
    host: document.getElementById("host"),
    ast: remarkReferenceBackend.parse(markdown),
    markdown,
    documentRevision: 1,
    onSelectionChange: (status) => statuses.push(status),
  });
  activeEditor = session.editor;
  session.editor.view.dispatch(session.editor.state.tr.setSelection(
    TextSelection.create(session.editor.state.doc, 1, 11),
  ));
  session.publishSelectionChange();
  assert.deepEqual(statuses, [{ selected: true, text: "Hello, 世界!" }]);
  session.editor.view.dispatch(session.editor.state.tr.setSelection(
    TextSelection.create(session.editor.state.doc, 1),
  ));
  session.publishSelectionChange();
  assert.deepEqual(statuses.at(-1), { selected: false });
});

function harness(markdown) {
  let state = createEditorState(markdown);
  const dispatch = (transaction) => {
    state = state.apply(transaction);
  };
  return {
    get state() { return state; },
    dispatch,
    select(text, offset = 0) {
      dispatch(state.tr.setSelection(TextSelection.create(
        state.doc,
        textPosition(state.doc, text, offset),
      )));
    },
    run(command) {
      return command(state, dispatch);
    },
  };
}

test("font commands format only the selected text and preserve the other font attribute", () => {
  const session = new WysiwygBridgeSession({ host: document.getElementById("host"),
    ast: remarkReferenceBackend.parse("前正文后"), markdown: "前正文后", documentRevision: 1 });
  activeEditor = session.editor;
  const editor = session.editor;
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 2, 4)));
  assert.equal(session.command("font_family:宋体").changed, true);
  assert.equal(session.command("font_size:18").changed, true);
  assert.equal(editor.state.doc.firstChild.childCount, 3);
  assert.equal(editor.state.doc.firstChild.child(1).text, "正文");
  assert.deepEqual(editor.state.doc.firstChild.child(1).marks.map(mark => [mark.type.name, mark.attrs.value]),
    [["font_family", "宋体"], ["font_size", "18"]]);
  const saved = editor.getMarkdown();
  assert.ok(saved.includes('font-family:宋体'));
  assert.ok(saved.includes('font-size:18pt'));
  assert.ok(parseMarkdown(saved).eq(editor.state.doc));
  assert.equal(editor.state.selection.from, 2);
  assert.equal(editor.state.selection.to, 4);
});

test("font formatting at the caret applies to subsequent typing and can be undone", () => {
  const h = harness("正文");
  h.select("正文", 2);
  h.run(fontFormattingCommand("font_family:Times New Roman", wysiwygSchema));
  h.run(fontFormattingCommand("font_size:10.5", wysiwygSchema));
  assert.equal(h.state.doc.textContent, "正文");
  h.dispatch(h.state.tr.insertText("新文字"));
  const inserted = h.state.doc.firstChild.lastChild;
  assert.equal(inserted.text, "新文字");
  assert.equal(wysiwygSchema.marks.font_family.isInSet(inserted.marks).attrs.value, "Times New Roman");
  assert.equal(wysiwygSchema.marks.font_size.isInSet(inserted.marks).attrs.value, "10.5");
  assert.ok(parseMarkdown(serializeMarkdown(h.state.doc)).eq(h.state.doc));
  assert.equal(h.run(undo), true);
  assert.equal(h.state.doc.textContent, "正文");
});

test("font spans round trip alongside emphasis, links, tables and source positions", () => {
  const source = '<span style="font-family:Arial">甲 **乙** [链接](https://example.com)</span> 后\n\n'
    + '| 标题 |\n| --- |\n| <span style="font-size:24pt">表格</span> |';
  const parsed = parseMarkdown(source);
  assert.ok(parseMarkdown(serializeMarkdown(parsed)).eq(parsed));
  const ast = remarkReferenceBackend.parse(source);
  const mapper = new MarkdownPositionMapper(ast, parsed, source);
  assert.equal(mapper.sourceToProseMirror(source.indexOf("乙")), textPosition(parsed, "乙"));
  assert.equal(mapper.sourceToProseMirror(source.indexOf("后")), textPosition(parsed, " 后", 1));
  assert.equal(mapper.proseMirrorToSource(textPosition(parsed, "表格")), source.indexOf("表格"));
});

test("font toolbar follows the selection, shows mixed values, and handles remounts", async () => {
  document.body.insertAdjacentHTML("afterbegin", '<section class="ribbon-panel"><input data-font-control="font_family"><input data-font-control="font_size"></section>');
  activeEditor = new MinimalWysiwygEditor(document.getElementById("host"),
    '<span style="font-family:Arial"><span style="font-size:18pt">甲</span></span>乙');
  const editor = activeEditor;
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 1, 2)));
  assert.equal(document.querySelector('[data-font-control="font_family"]').value, "Arial");
  assert.equal(document.querySelector('[data-font-control="font_size"]').value, "18");
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 1, 3)));
  assert.equal(document.querySelector('[data-font-control="font_size"]').value, "");
  assert.equal(document.querySelector('[data-font-control="font_size"]').placeholder, "混合");
  document.querySelector('.ribbon-panel').innerHTML = '<input data-font-control="font_family"><input data-font-control="font_size">';
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 1, 2)));
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(document.querySelector('[data-font-control="font_size"]').value, "18");
});

test("font commands reject invalid values and do not format code blocks", () => {
  for (const name of ["font_size:0", "font_size:513", "font_size:NaN", "font_family:Arial; color:red", 'font_family:a"b']) {
    assert.equal(fontFormattingCommand(name, wysiwygSchema), null);
  }
  const h = harness("```\ncode\n```");
  h.select("code");
  assert.equal(h.run(fontFormattingCommand("font_size:18", wysiwygSchema)), false);
});

function keydown(editor, key, options = {}) {
  const event = new KeyboardEvent("keydown", {
    key,
    bubbles: true,
    cancelable: true,
    ...options,
  });
  const dispatched = editor.view.dom.dispatchEvent(event);
  return { dispatched, event };
}

function flushDomObserver() {
  return new Promise((resolve) => setTimeout(resolve, 30));
}

test("schema exposes phase 1 core and phase 2 business nodes from one source", () => {
  for (const name of [
    "doc", "paragraph", "blockquote", "heading", "code_block", "text",
    "ordered_list", "bullet_list", "list_item", "table", "image",
    "math_inline", "math_block", "page_break", "footnote_definition", "footnote_reference",
    "opaque_block", "opaque_inline",
  ]) {
    assert.ok(wysiwygSchema.nodes[name], name);
  }
  for (const name of ["link", "em", "strong", "code", "strike"]) {
    assert.ok(wysiwygSchema.marks[name], name);
  }
  for (const name of [
    "horizontal_rule", "image", "math_inline", "math_block", "page_break", "footnote_reference",
    "opaque_block", "opaque_inline",
  ]) {
    assert.equal(wysiwygSchema.nodes[name].isAtom, true, name);
  }
});

test("basic Markdown reaches a stable second roundtrip", () => {
  const initial = `# 标题

含有 **粗体**、*斜体*、[链接](https://example.com) 和 \`代码\`。

> 引用

${nestedListMarkdown}

\`\`\`
let 中文 = true;
\`\`\``;
  const first = serializeMarkdown(parseMarkdown(initial));
  const second = serializeMarkdown(parseMarkdown(first));

  assert.equal(second, first);
  assert.match(first, /A\.1\.1/);
  assert.match(first, /let 中文 = true/);
});

test("phase 2 syntax becomes explicit nodes instead of escaped ordinary text", () => {
  const documentNode = parseMarkdown(
    "| A | B |\n| --- | --- |\n| C | D |\n\n行内公式 $x^2$\n\n<div>保留</div>",
  );
  assert.equal(documentNode.child(0).type.name, "table");
  assert.equal(documentNode.child(1).child(1).type.name, "math_inline");
  assert.equal(documentNode.child(2).type.name, "opaque_block");
});

test("the math renderer exposes the renderInto API required by math node views", async () => {
  const math = await import("./math.js");
  const formula = document.createElement("span");
  const result = window.InfiniteMathRenderer.renderInto(formula, "x^2", false);

  assert.equal(window.InfiniteMathRenderer.renderInto, math.renderInto);
  assert.equal(result.ok, true);
  assert.ok(formula.querySelector(".katex"));
});

test("double-clicking math opens a live editor and applies the updated source", async () => {
  await import("./math.js");
  activeEditor = new MinimalWysiwygEditor(
    document.getElementById("host"),
    "公式 $x^2$。",
  );
  const formula = activeEditor.view.dom.querySelector(".infinite-math");
  formula.dispatchEvent(new Event("dblclick", { bubbles: true, cancelable: true }));

  const overlay = document.querySelector(".infinite-math-editor-overlay");
  const input = overlay.querySelector(".infinite-math-editor-input");
  const preview = overlay.querySelector(".infinite-math-editor-preview-content");
  assert.equal(input.value, "x^2");
  assert.ok(preview.querySelector(".katex"));

  input.value = String.raw`\frac{a}{b}`;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  assert.ok(preview.querySelector(".katex"));
  overlay.querySelector(".infinite-math-editor-button.primary").click();

  assert.equal(document.querySelector(".infinite-math-editor-overlay"), null);
  assert.equal(activeEditor.getMarkdown(), String.raw`公式 $\frac{a}{b}$。`);
});

test("a focused formula can open the math editor from the keyboard", async () => {
  await import("./math.js");
  activeEditor = new MinimalWysiwygEditor(
    document.getElementById("host"),
    "公式 $x^2$。",
  );
  const formula = activeEditor.view.dom.querySelector(".infinite-math");
  formula.dispatchEvent(new KeyboardEvent("keydown", {
    key: "Enter",
    bubbles: true,
    cancelable: true,
  }));

  assert.ok(document.querySelector(".infinite-math-editor-overlay"));
  document.querySelector(".infinite-math-editor-close").click();
});

test("the math editor reports invalid syntax without overwriting the formula", async () => {
  await import("./math.js");
  activeEditor = new MinimalWysiwygEditor(
    document.getElementById("host"),
    "公式 $x^2$。",
  );
  activeEditor.view.dom.querySelector(".infinite-math").dispatchEvent(
    new Event("dblclick", { bubbles: true, cancelable: true }),
  );
  const input = document.querySelector(".infinite-math-editor-input");
  input.value = String.raw`\frac{`;
  input.dispatchEvent(new Event("input", { bubbles: true }));

  const save = document.querySelector(".infinite-math-editor-button.primary");
  assert.equal(save.disabled, true);
  assert.match(document.querySelector(".infinite-math-editor-error").textContent, /expected|Expected/u);
  document.querySelector(".infinite-math-editor-close").click();
  assert.equal(activeEditor.getMarkdown(), "公式 $x^2$。");
});

test("phase 2 regression corpus reaches a stable second roundtrip", () => {
  const initial = `- [x] 已完成
- [ ] 待办

| 左 | 右 |
| :--- | ---: |
| **粗体** | ~~删除~~ |

行内公式 $x^2$。

$$
E = mc^2
$$

<!-- infinite-editor:page-break -->

![资源图片](document.assets/sample-image.png "示例")

---`;
  const documentNode = parseMarkdown(initial);
  const first = serializeMarkdown(documentNode);
  const second = serializeMarkdown(parseMarkdown(first));

  assert.equal(second, first);
  assert.deepEqual(
    documentNode.content.content.map((node) => node.type.name),
    [
      "bullet_list", "table", "paragraph", "math_block", "page_break",
      "paragraph", "horizontal_rule",
    ],
  );
  assert.equal(documentNode.child(0).child(0).attrs.checked, true);
  assert.equal(documentNode.child(1).attrs.align[0], "left");
  assert.equal(documentNode.child(1).attrs.align[1], "right");
});

test("unknown HTML and directives remain opaque and byte-stable", () => {
  const initial = `<custom-directive data-preserve="true">未知源码</custom-directive>

:::warning{#keep}
unknown **body**
:::

正文 :abbr[HTML]{title="Hypertext"} 结尾`;
  const documentNode = parseMarkdown(initial);
  const first = serializeMarkdown(documentNode);
  const second = serializeMarkdown(parseMarkdown(first));

  assert.equal(first, initial);
  assert.equal(second, first);
  assert.equal(documentNode.child(0).type.name, "paragraph");
  assert.equal(documentNode.child(0).child(0).type.name, "opaque_inline");
  assert.equal(documentNode.child(1).attrs.kind, "containerDirective");
  assert.equal(documentNode.child(2).child(1).type.name, "opaque_inline");
});

test("reference links normalize semantically while preserving their source definition", () => {
  const initial = `[ref]: https://example.com "标题"

访问 [链接][ref]。`;
  const documentNode = parseMarkdown(initial);
  const first = serializeMarkdown(documentNode);
  const second = serializeMarkdown(parseMarkdown(first));

  assert.equal(documentNode.child(0).type.name, "link_definition");
  assert.equal(documentNode.child(0).attrs.identifier, "ref");
  assert.equal(documentNode.child(0).attrs.href, "https://example.com");
  assert.equal(second, first);
  assert.match(first, /^\[ref\]: https:\/\/example\.com "标题"/u);
  assert.match(first, /\[链接\]\(https:\/\/example\.com "标题"\)/u);
});

test("reference definitions stay in Markdown but are hidden in WYSIWYG", () => {
  const editor = new MinimalWysiwygEditor(
    document.getElementById("host"),
    `[guide]: https://www.markdownguide.org/ "Markdown Guide"

[普通链接][guide]`,
  );
  activeEditor = editor;

  const definition = editor.view.dom.querySelector("[data-link-definition]");
  assert.ok(definition);
  assert.equal(definition.hidden, true);
  assert.equal(definition.getAttribute("aria-hidden"), "true");
  assert.match(editor.getMarkdown(), /^\[guide\]: https:\/\/www\.markdownguide\.org\//u);
  assert.equal(editor.view.dom.querySelector("[data-opaque-source]"), null);
});

test("footnotes render as wrapped, editable text and keep Markdown syntax", () => {
  const initial = `See the regulation[^2].

[^2]: Regulation (EU) 2016/679 (GDPR), art 25; European Data Protection Board,
    Guidelines on Data Protection by Design and by Default.

[^5]: *Ibid.*`;
  const ast = remarkReferenceBackend.parse(initial);
  assert.equal(ast.children[0].children[1].kind, "footnote_reference");
  assert.equal(ast.children[1].kind, "footnote_definition");

  const documentNode = parseMarkdown(initial);
  assert.equal(documentNode.child(0).child(1).type.name, "footnote_reference");
  assert.equal(documentNode.child(1).type.name, "footnote_definition");
  const mapper = new MarkdownPositionMapper(ast, documentNode, initial);
  const sourcePosition = initial.indexOf("Regulation") + 5;
  assert.equal(mapper.proseMirrorToSource(mapper.sourceToProseMirror(sourcePosition)), sourcePosition);
  const first = serializeMarkdown(documentNode);
  assert.equal(serializeMarkdown(parseMarkdown(first)), first);
  assert.match(first, /\[\^2\]: Regulation \(EU\)/u);
  assert.match(first, /\[\^5\]: \*Ibid\.\*/u);

  activeEditor = new MinimalWysiwygEditor(document.getElementById("host"), initial);
  const definition = activeEditor.view.dom.querySelector('[data-footnote-definition="2"]');
  assert.ok(definition);
  assert.equal(activeEditor.view.dom.querySelector('[data-footnote-reference="2"]').textContent, "[2]");
  assert.match(definition.textContent, /Guidelines on Data Protection/u);
  assert.equal(activeEditor.view.dom.querySelector("[data-opaque-source]"), null);
  assert.equal(definition.querySelector("pre"), null);
  assert.ok(definition.querySelector("[data-footnote-content] p"));

  let contentPosition = null;
  activeEditor.state.doc.descendants((node, position) => {
    if (contentPosition === null && node.isText && node.text.startsWith("Regulation")) {
      contentPosition = position;
    }
  });
  assert.notEqual(contentPosition, null);
  activeEditor.view.dispatch(activeEditor.state.tr.insertText("Updated ", contentPosition));
  assert.match(activeEditor.getMarkdown(), /\[\^2\]: Updated Regulation/u);
  assert.equal(serializeMarkdown(parseMarkdown(activeEditor.getMarkdown())), activeEditor.getMarkdown());
});

test("the editor core depends on an injectable AST backend contract", () => {
  let received = null;
  const backend = {
    parse(markdown) {
      received = markdown;
      return {
        version: 1,
        children: [{
          kind: "paragraph",
          children: [{ kind: "text", value: "来自统一 AST" }],
        }],
      };
    },
  };
  const state = createEditorState("后端输入", { backend });

  assert.equal(received, "后端输入");
  assert.equal(state.doc.textContent, "来自统一 AST");
});

test("Remark adapter matches the shared Infinite AST v1 golden contract", () => {
  const markdown = readFileSync(
    new URL("./wysiwyg/fixtures/infinite_ast_v1.md", import.meta.url),
    "utf8",
  );
  const expected = JSON.parse(readFileSync(
    new URL("./wysiwyg/fixtures/infinite_ast_v1.json", import.meta.url),
    "utf8",
  ));

  const actual = remarkReferenceBackend.parse(markdown);
  const { source_map: sourceMap, ...semanticDocument } = actual;
  assert.deepEqual(semanticDocument, expected);
  assert.ok(sourceMap.length > actual.children.length);
});

test("Remark source maps use the same UTF-16 coordinate contract as Rust", () => {
  const documentNode = remarkReferenceBackend.parse("中文 **粗体**");
  assert.deepEqual(documentNode.source_map, [
    { path: [0], from: 0, to: 9 },
    { path: [0, 0], from: 0, to: 3 },
    { path: [0, 1], from: 3, to: 9 },
    { path: [0, 1, 0], from: 5, to: 7 },
  ]);
});

test("source and ProseMirror positions map through Chinese marked text", () => {
  const markdown = "# 中文 **粗体** 尾";
  const ast = remarkReferenceBackend.parse(markdown);
  const documentNode = parseMarkdown(markdown);
  const mapper = new MarkdownPositionMapper(ast, documentNode, markdown);

  assert.equal(mapper.sourceToProseMirror(8), 5);
  assert.equal(mapper.proseMirrorToSource(5), 8);
  assert.equal(mapper.sourceToProseMirror(2), 1);
  assert.equal(mapper.proseMirrorToSource(1), 2);
});

test("the editor rejects an unknown Infinite AST version before constructing state", () => {
  const backend = {
    parse() {
      return { version: 2, children: [] };
    },
  };

  assert.throws(
    () => createEditorState("", { backend }),
    /不支持 Infinite AST v2/u,
  );
});

test("the versioned bridge debounces transaction snapshots into one revisioned envelope", async () => {
  const changes = [];
  const session = new WysiwygBridgeSession({
    host: document.getElementById("host"),
    ast: remarkReferenceBackend.parse("正文"),
    markdown: "正文",
    documentRevision: 7,
    editRevision: 3,
    changeDebounceMs: 10,
    onChange: (change) => changes.push(change),
  });
  activeEditor = session.editor;

  session.editor.view.dispatch(session.editor.state.tr.insertText("新", 3));
  session.editor.view.dispatch(session.editor.state.tr.insertText("版", 4));
  assert.equal(changes.length, 0);
  await new Promise((resolve) => setTimeout(resolve, 20));

  assert.equal(changes.length, 1);
  assert.deepEqual(changes[0], {
    bridge_version: 1,
    document_revision: 7,
    edit_revision: 5,
    origin: "wysiwyg-input",
    markdown: "正文新版",
  });
});

test("blur flushes the latest WYSIWYG transaction before a mode or tab switch", async () => {
  const changes = [];
  const session = new WysiwygBridgeSession({
    host: document.getElementById("host"),
    ast: remarkReferenceBackend.parse("正文"),
    markdown: "正文",
    documentRevision: 7,
    changeDebounceMs: 1000,
    onChange: (change) => changes.push(change),
  });
  activeEditor = session.editor;

  session.editor.view.dispatch(session.editor.state.tr.insertText("新", 3));
  session.editor.view.dom.dispatchEvent(new Event("blur"));

  assert.equal(changes.length, 1);
  assert.equal(changes[0].origin, "wysiwyg-blur");
  assert.equal(changes[0].markdown, "正文新");
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(changes.length, 1);
});

test("the bridge defers external replacement and mode switching during Chinese composition", async () => {
  const session = new WysiwygBridgeSession({
    host: document.getElementById("host"),
    ast: remarkReferenceBackend.parse("原文"),
    markdown: "原文",
    documentRevision: 8,
    editRevision: 1,
  });
  activeEditor = session.editor;
  session.editor.view.dom.dispatchEvent(new CompositionEvent("compositionstart", {
    bubbles: true,
    data: "中",
  }));

  assert.deepEqual(session.prepareModeSwitch(), {
    ok: false,
    deferred: true,
    reason: "composition",
  });
  assert.deepEqual(session.setDocument({
    ast: remarkReferenceBackend.parse("外部新文档"),
    markdown: "外部新文档",
    documentRevision: 9,
    editRevision: 0,
  }), { ok: true, applied: false, deferred: true });
  assert.equal(session.editor.getMarkdown(), "原文");

  session.editor.view.dom.dispatchEvent(new CompositionEvent("compositionend", {
    bubbles: true,
    data: "中文",
  }));
  await new Promise((resolve) => setTimeout(resolve, 40));

  assert.equal(session.editor.getMarkdown(), "外部新文档");
  assert.equal(session.documentRevision, 9);
});

test("the bridge rejects stale snapshots and prepares an explicit switch snapshot", () => {
  const changes = [];
  const session = new WysiwygBridgeSession({
    host: document.getElementById("host"),
    ast: remarkReferenceBackend.parse("稳定内容"),
    markdown: "稳定内容",
    documentRevision: 10,
    editRevision: 2,
    changeDebounceMs: 1000,
    onChange: (change) => changes.push(change),
  });
  activeEditor = session.editor;

  assert.deepEqual(session.setDocument({
    ast: remarkReferenceBackend.parse("过期"),
    markdown: "过期",
    documentRevision: 10,
    editRevision: 1,
  }), { ok: true, applied: false, stale: true });
  session.editor.view.dispatch(session.editor.state.tr.insertText("！", 5));
  const snapshot = session.prepareModeSwitch();

  assert.equal(snapshot.ok, true);
  assert.equal(snapshot.document_revision, 10);
  assert.equal(snapshot.edit_revision, 3);
  assert.equal(snapshot.markdown, "稳定内容！");
  assert.equal(typeof snapshot.view.scroll_ratio, "number");
  assert.equal(changes.length, 1);
  assert.equal(changes[0].origin, "wysiwyg-switch");
});

test("production node views resolve resource paths without changing Markdown", () => {
  const path = "document.assets/image.png";
  const session = new WysiwygBridgeSession({
    host: document.getElementById("host"),
    ast: remarkReferenceBackend.parse(`![图](${path})`),
    markdown: `![图](${path})`,
    documentRevision: 11,
    resources: { [path]: "data:image/png;base64,AQID" },
  });
  activeEditor = session.editor;

  const image = document.querySelector(".infinite-pm-image");
  assert.equal(image.dataset.markdownSrc, path);
  assert.equal(image.src, "data:image/png;base64,AQID");
  assert.equal(session.prepareModeSwitch().markdown, `![图](${path})`);
});

test("native image paste returns through the existing Rust clipboard request channel", () => {
  let complete = null;
  window.InfiniteMarkdownEditor = {
    clipboardMayContainImage: () => true,
    requestClipboardImage(callback) {
      complete = callback;
      return true;
    },
  };
  const session = new WysiwygBridgeSession({
    host: document.getElementById("host"),
    ast: remarkReferenceBackend.parse("前后"),
    markdown: "前后",
    documentRevision: 12,
  });
  activeEditor = session.editor;
  const event = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", {
    value: {
      files: [],
      types: ["image/png"],
      getData: () => "",
    },
  });

  session.editor.view.dom.dispatchEvent(event);
  complete("document.assets/pasted.png");

  assert.match(session.editor.getMarkdown(), /!\[粘贴的图片\]\(document\.assets\/pasted\.png\)/u);
  delete window.InfiniteMarkdownEditor;
});

test("paste uses a native caret moved before the selectionchange event", () => {
  activeEditor = new MinimalWysiwygEditor(document.getElementById("host"), "Keep this text.");
  const view = activeEditor.view;
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1, 15)));
  view.focus();
  const text = view.dom.querySelector("p").firstChild;
  // A click may move the DOM caret just before the browser dispatches paste.
  document.getSelection().collapse(text, text.length);
  const event = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: {
    getData: type => type === "text/plain" ? " Added." : "",
  } });
  view.dom.dispatchEvent(event);
  assert.equal(activeEditor.getMarkdown(), "Keep this text. Added.");
});

test("pagination preserves a native caret moved before the selectionchange event", () => {
  activeEditor = new MinimalWysiwygEditor(document.getElementById("host"), "Keep this text.");
  const view = activeEditor.view;
  const original = view.state.doc;
  view.dispatch(view.state.tr.setSelection(TextSelection.create(original, 1, 15)));
  view.focus();
  const text = view.dom.querySelector("p").firstChild;
  document.getSelection().collapse(text, text.length);
  setPaginationBoundaries(view, [{ position: 7, height: 200 }]);
  assert.equal(view.state.selection.empty, true);
  assert.equal(view.state.selection.head, original.firstChild.nodeSize - 1);
  assert.equal(view.state.doc, original);
  assert.equal(document.getSelection().isCollapsed, true);
});

test("production toolbar block commands toggle without trapping the selection", () => {
  const session = new WysiwygBridgeSession({
    host: document.getElementById("host"),
    ast: remarkReferenceBackend.parse("段落"),
    markdown: "段落",
    documentRevision: 13,
  });
  activeEditor = session.editor;

  assert.equal(session.command("heading2").changed, true);
  assert.equal(session.editor.getMarkdown(), "## 段落");
  assert.equal(session.command("heading2").changed, true);
  assert.equal(session.editor.getMarkdown(), "段落");
  assert.equal(session.command("quote").changed, true);
  assert.equal(session.editor.getMarkdown(), "> 段落");
  assert.equal(session.command("quote").changed, true);
  assert.equal(session.editor.getMarkdown(), "段落");
  assert.equal(session.command("unordered_list").changed, true);
  assert.equal(session.editor.getMarkdown(), "* 段落");
  assert.equal(session.command("unordered_list").changed, true);
  assert.equal(session.editor.getMarkdown(), "段落");
});

test("Markdown ribbon commands cover heading six, task lists, and tables", () => {
  const session = new WysiwygBridgeSession({
    host: document.getElementById("host"),
    ast: remarkReferenceBackend.parse("段落"),
    markdown: "段落",
    documentRevision: 14,
  });
  activeEditor = session.editor;
  assert.equal(session.command("heading6").changed, true);
  assert.equal(session.editor.getMarkdown(), "###### 段落");
  assert.equal(session.command("paragraph").changed, true);
  assert.equal(session.command("task_list").changed, true);
  assert.match(session.editor.getMarkdown(), /\[[ ]\] 段落/u);
  assert.equal(session.command("table").changed, true);
  assert.match(session.editor.getMarkdown(), /\|/u);
});

test("rich table insertion uses requested dimensions and places the caret in its first header", () => {
  const editor = harness("段落");
  const command = blockCommands(wysiwygSchema).table(4, 3);
  assert.equal(editor.run(command), true);
  const table = editor.state.doc.firstChild;
  assert.equal(table.type.name, "table");
  assert.equal(table.childCount, 4);
  for (let index = 0; index < table.childCount; index += 1) {
    assert.equal(table.child(index).childCount, 3);
  }
  assert.equal(editor.state.selection.$from.node(-1).type.name, "table_header");
  assert.equal(editor.state.selection.from, 4);
  const markdown = serializeMarkdown(editor.state.doc);
  assert.equal(parseMarkdown(markdown).firstChild.childCount, 4);
});

test("rich ribbon accepts a table dimension command", () => {
  const session = new WysiwygBridgeSession({
    host: document.getElementById("host"),
    ast: remarkReferenceBackend.parse("段落"),
    markdown: "段落",
    documentRevision: 16,
  });
  activeEditor = session.editor;
  assert.equal(session.command("table:3x4").changed, true);
  assert.equal(session.editor.state.doc.firstChild.childCount, 3);
  assert.equal(session.editor.state.doc.firstChild.firstChild.childCount, 4);
  assert.equal(session.command("table:0x4").ok, false);
});

test("rich-text ribbon inserts a link and image using supplied URLs", () => {
  const session = new WysiwygBridgeSession({
    host: document.getElementById("host"),
    ast: remarkReferenceBackend.parse("段落"),
    markdown: "段落",
    documentRevision: 15,
  });
  activeEditor = session.editor;
  const originalPrompt = window.prompt;
  window.prompt = () => "https://example.com/image.png";
  try {
    const position = textPosition(session.editor.state.doc, "段落");
    session.editor.view.dispatch(session.editor.state.tr.setSelection(
      TextSelection.create(session.editor.state.doc, position, position + 2),
    ));
    assert.equal(session.command("link").opened, true);
    const address = document.getElementById("infinite-link-href");
    address.value = "https://example.com/image.png";
    address.dispatchEvent(new Event("input", { bubbles: true }));
    document.querySelector(".infinite-link-dialog").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    assert.match(session.editor.getMarkdown(), /\[段落\]\(https:\/\/example\.com\/image\.png\)/u);
    assert.equal(session.command("image").changed, true);
    assert.match(session.editor.getMarkdown(), /!\[图片\]\(https:\/\/example\.com\/image\.png\)/u);
  } finally {
    window.prompt = originalPrompt;
  }
});

test("Markdown input rules create structural heading and list nodes", () => {
  const heading = new MinimalWysiwygEditor(document.getElementById("host"), "");
  activeEditor = heading;
  let handled = false;
  heading.view.someProp("handleTextInput", (handler) => {
    handled = handler(heading.view, 1, 1, "## ");
    return handled;
  });
  assert.equal(handled, true);
  assert.equal(heading.state.doc.child(0).type.name, "heading");
  assert.equal(heading.state.doc.child(0).attrs.level, 2);

  heading.setMarkdown("");
  heading.view.someProp("handleTextInput", (handler) => {
    handled = handler(heading.view, 1, 1, "- ");
    return handled;
  });
  assert.equal(handled, true);
  assert.equal(heading.state.doc.child(0).type.name, "bullet_list");
});

test("visual pagination uses decorations without changing content or history", () => {
  const editor = new MinimalWysiwygEditor(document.getElementById("host"), "第一页\n\n第二页");
  activeEditor = editor;
  const before = editor.state.doc;
  const boundary = editor.state.doc.child(0).nodeSize;

  assert.equal(setPaginationBoundaries(editor.view, [boundary]), true);
  assert.equal(editor.state.doc.eq(before), true);
  assert.equal(paginationKey.getState(editor.state).decorations.find().length, 1);
  assert.equal(undo(editor.state, editor.view.dispatch), false);
});

test("page status is derived from cached boundaries without layout reads", () => {
  const boundaries = [{ position: 10 }, { position: 25 }, { position: 40 }];
  assert.deepEqual(pageStatusAtPosition(boundaries, 0), { current: 1, total: 4 });
  assert.deepEqual(pageStatusAtPosition(boundaries, 10), { current: 2, total: 4 });
  assert.deepEqual(pageStatusAtPosition(boundaries, 39), { current: 3, total: 4 });
  assert.deepEqual(pageStatusAtPosition(boundaries, 100), { current: 4, total: 4 });
  assert.deepEqual(pageStatusAtPosition([], 0), { current: 1, total: 1 });
});

test("pagination gaps fill the unused page area before the next block", () => {
  const blocks = [
    { position: 0, top: 0, bottom: 180 },
    { position: 5, top: 220, bottom: 980 },
    { position: 10, top: 1000, bottom: 1200 },
  ];
  assert.deepEqual(calculatePaginationBoundaries(blocks, 900, 200), [
    { position: 5, height: 880, kind: "automatic" },
    { position: 10, height: 320, kind: "automatic" },
  ]);
  assert.equal(calculatePaginationLayout(blocks, 900, 200).tailHeight, 700);
});

test("an explicit page-break node always starts the following block on a new page", () => {
  const blocks = [
    { position: 0, endPosition: 5, top: 0, bottom: 100 },
    {
      position: 5,
      endPosition: 6,
      top: 120,
      bottom: 148,
      forcePageBreakAfter: true,
    },
    { position: 6, endPosition: 12, top: 180, bottom: 300 },
  ];
  assert.deepEqual(calculatePaginationBoundaries(blocks, 900, 200), [
    { position: 6, height: 920, kind: "explicit" },
  ]);
  assert.equal(calculatePaginationLayout(blocks, 900, 200).tailHeight, 780);
});

test("pagination fills a short final page without adding document content", () => {
  assert.deepEqual(calculatePaginationLayout([
    { position: 0, top: 0, bottom: 260 },
  ], 900, 200), {
    boundaries: [],
    tailHeight: 640,
  });
});

test("task and strike commands produce ordinary undoable transactions", () => {
  const editor = harness("- [ ] 待办\n\n删除文字");
  editor.select("待办");
  assert.equal(editor.run(blockCommands(wysiwygSchema).setTaskChecked(true)), true);
  editor.dispatch(editor.state.tr.setSelection(TextSelection.create(
    editor.state.doc,
    textPosition(editor.state.doc, "删除文字"),
    textPosition(editor.state.doc, "删除文字", 4),
  )));
  assert.equal(editor.run(toolbarCommands(wysiwygSchema).strike), true);
  assert.equal(serializeMarkdown(editor.state.doc), "* [x] 待办\n\n~~删除文字~~");
  assert.equal(editor.run(undo), true);
  assert.equal(serializeMarkdown(editor.state.doc), "* [x] 待办\n\n删除文字");
});

test("business-node insertion commands create schema-owned atomic nodes", () => {
  const editor = harness("前后");
  const commands = blockCommands(wysiwygSchema);
  editor.select("前后", 1);
  assert.equal(editor.run(commands.image({ src: "a.png", alt: "A", title: null })), true);
  assert.equal(editor.run(commands.inlineMath("x^2")), true);
  assert.equal(serializeMarkdown(editor.state.doc), "前![A](a.png)$x^2$后");

  editor.dispatch(editor.state.tr.setSelection(TextSelection.create(
    editor.state.doc,
    editor.state.doc.content.size - 1,
  )));
  assert.equal(editor.run(commands.pageBreak()), true);
  assert.equal(nodePosition(editor.state.doc, "page_break") > 0, true);
  assert.equal(editor.state.selection.$from.parent.type, wysiwygSchema.nodes.paragraph);
});

test("a trailing explicit page break opens with an editable paragraph after it", () => {
  const documentNode = parseMarkdown("正文\n\n<!-- infinite-editor:page-break -->");
  assert.equal(documentNode.child(documentNode.childCount - 2).type.name, "page_break");
  assert.equal(documentNode.lastChild.type.name, "paragraph");
  assert.equal(serializeMarkdown(documentNode), "正文\n\n<!-- infinite-editor:page-break -->");
});

test("one deletion removes exactly one selected atomic image and undo restores it", () => {
  const editor = harness("前![A](a.png)后");
  const imagePosition = nodePosition(editor.state.doc, "image");
  editor.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, imagePosition)));
  editor.dispatch(editor.state.tr.deleteSelection());

  assert.equal(serializeMarkdown(editor.state.doc), "前后");
  assert.equal(editor.run(undo), true);
  assert.equal(serializeMarkdown(editor.state.doc), "前![A](a.png)后");
});

test("Enter in a task item creates one new unchecked task item", () => {
  const editor = harness("- [x] 前后\n- [ ] 后续");
  editor.select("前后", 1);
  assert.equal(editor.run(listCommands(wysiwygSchema).enter), true);
  assert.equal(serializeMarkdown(editor.state.doc), "* [x] 前\n* [ ] 后\n* [ ] 后续");
  assert.deepEqual(
    editor.state.doc.child(0).content.content.map((item) => item.attrs.checked),
    [true, false, false],
  );
});

test("code fence language and explicit hard breaks stabilize without dropping semantics", () => {
  const initial = "```rust title=demo\nfn main() {}\n```\n\n第一行<br/>\n第二行";
  const first = serializeMarkdown(parseMarkdown(initial));
  const second = serializeMarkdown(parseMarkdown(first));

  assert.equal(second, first);
  assert.match(first, /^```rust title=demo/mu);
  assert.match(first, /第一行  \n第二行/u);
});

test("Typora-style editing preserves sequential spaces and recognizes a space hard break", () => {
  const initial = "第一行    中间  \n第二行";
  const documentNode = parseMarkdown(initial);
  const paragraph = documentNode.firstChild;

  assert.equal(paragraph.type.name, "paragraph");
  assert.equal(paragraph.textContent, "第一行    中间第二行");
  assert.equal(paragraph.content.content.some((node) => node.type.name === "hard_break"), true);
  assert.equal(serializeMarkdown(documentNode), "第一行    中间  \n第二行");
});

test("backslash and HTML hard breaks are canonicalized to trailing spaces", () => {
  const documentNode = parseMarkdown("第一行\\\n第二行");

  assert.equal(documentNode.firstChild.content.content.some(
    (node) => node.type.name === "hard_break",
  ), true);
  assert.equal(serializeMarkdown(documentNode), "第一行  \n第二行");
  assert.equal(serializeMarkdown(parseMarkdown("第一行<br/>第二行")), "第一行  \n第二行");
});

test("Shift+Tab lifts only A.1.1 and its legal subtree", () => {
  const editor = harness(nestedListMarkdown);
  const commands = listCommands(wysiwygSchema);
  editor.select("A.1.1");

  assert.equal(editor.run(commands.outdent), true);
  assert.deepEqual(
    Object.fromEntries(["A", "A.1", "A.1.1", "A.1.2", "A.2", "B"]
      .map((label) => [label, listDepth(editor.state.doc, label)])),
    { A: 1, "A.1": 2, "A.1.1": 2, "A.1.2": 3, "A.2": 2, B: 1 },
  );
});

test("Tab and Shift+Tab are single-level transactions with undo/redo", () => {
  const editor = harness(nestedListMarkdown);
  const commands = listCommands(wysiwygSchema);
  editor.select("A.1.1");

  assert.equal(editor.run(commands.outdent), true);
  const outdented = serializeMarkdown(editor.state.doc);
  assert.equal(listDepth(editor.state.doc, "A.1.1"), 2);
  assert.equal(editor.run(commands.indent), true);
  const indented = serializeMarkdown(editor.state.doc);
  assert.equal(listDepth(editor.state.doc, "A.1.1"), 3);
  assert.equal(listDepth(editor.state.doc, "A.1.2"), 4);

  assert.equal(editor.run(undo), true);
  assert.equal(serializeMarkdown(editor.state.doc), outdented);
  assert.equal(editor.state.selection.$from.parent.textContent, "A.1.1");
  assert.equal(editor.run(undo), true);
  assert.equal(serializeMarkdown(editor.state.doc), nestedListMarkdown);
  assert.equal(editor.state.selection.$from.parent.textContent, "A.1.1");
  assert.equal(editor.run(redo), true);
  assert.equal(serializeMarkdown(editor.state.doc), outdented);
  assert.equal(editor.run(redo), true);
  assert.equal(serializeMarkdown(editor.state.doc), indented);
  assert.equal(editor.state.selection.$from.parent.textContent, "A.1.1");
});

test("Enter splits a nested non-empty list item without changing its siblings", () => {
  const editor = harness("- 父项\n  - 子项\n  - 后续\n- B");
  const commands = listCommands(wysiwygSchema);
  editor.select("子项", 1);

  assert.equal(editor.run(commands.enter), true);
  assert.equal(serializeMarkdown(editor.state.doc), "* 父项\n  * 子\n  * 项\n  * 后续\n* B");
  assert.equal(listDepth(editor.state.doc, "后续"), 2);
  assert.equal(listDepth(editor.state.doc, "B"), 1);
});

test("Enter on an empty nested marker returns to the parent list", () => {
  const editor = harness("- 父项\n  - 临时\n  - 后续\n- B");
  editor.select("临时");
  const temporary = textPosition(editor.state.doc, "临时");
  editor.dispatch(
    editor.state.tr
      .delete(temporary, temporary + 2)
      .setMeta("addToHistory", false),
  );
  const commands = listCommands(wysiwygSchema);

  assert.equal(editor.run(commands.enter), true);
  assert.equal(selectionListDepth(editor.state), 1);
  assert.equal(editor.state.selection.$from.node(-1).type.name, "list_item");
  assert.equal(editor.state.selection.$from.index(-1), 0);
  assert.equal(listDepth(editor.state.doc, "后续"), 2);
  assert.equal(listDepth(editor.state.doc, "B"), 1);
});

test("Backspace removes a list marker before deleting the paragraph boundary", () => {
  const editor = harness("- 父项\n  - 子项\n  - 后续\n- B");
  const commands = listCommands(wysiwygSchema);
  editor.select("子项");

  assert.equal(editor.run(commands.backspace), true);
  assert.equal(serializeMarkdown(editor.state.doc), "* 父项\n\n  子项\n  * 后续\n* B");
  assert.equal(editor.state.selection.$from.parent.textContent, "子项");
  assert.equal(editor.state.selection.$from.parentOffset, 0);
  assert.equal(listDepth(editor.state.doc, "后续"), 2);
  assert.equal(listDepth(editor.state.doc, "B"), 1);
  assert.equal(editor.run(commands.backspace), true);
  assert.equal(serializeMarkdown(editor.state.doc), "* 父项子项\n  * 后续\n* B");
  assert.equal(editor.state.selection.$from.parentOffset, 2);
});

test("Backspace on the blank body after a sublist exits its list before deleting the blank", () => {
  const source = "- a) 引用\n  - No idea in Westlaw\n\n  &nbsp;\n- b) 下一案例\n  - What were the issues?";
  const editor = harness(source);
  const before = editor.state.doc;
  const blank = nodePosition(before, "paragraph", node => node.content.size === 0) + 1;
  editor.dispatch(editor.state.tr.setSelection(TextSelection.create(before, blank)));
  assert.equal(editor.run(listCommands(wysiwygSchema).backspace), true);
  assert.equal(editor.state.selection.$from.parent.textContent, "");
  assert.equal(selectionListDepth(editor.state), 0);
  assert.equal(listDepth(editor.state.doc, "b) 下一案例"), 1);
  assert.equal(listDepth(editor.state.doc, "What were the issues?"), 2);
  assert.equal(serializeMarkdown(editor.state.doc), "* a) 引用\n  * No idea in Westlaw\n\n&nbsp;\n\n* b) 下一案例\n  * What were the issues?");
  assert.equal(editor.run(undo), true);
  assert.ok(editor.state.doc.eq(before));
  assert.equal(editor.state.selection.from, blank);
  assert.equal(editor.run(redo), true);
  assert.equal(editor.state.selection.$from.parent.textContent, "");
  assert.equal(editor.run(listCommands(wysiwygSchema).backspace), true);
  assert.equal(editor.state.selection.$from.parent.textContent, "No idea in Westlaw");
  assert.equal(editor.state.selection.$from.parentOffset, 18);
});

const caseAnalysisSource = (blankIndent = "       ") => `1. Only a small part of the following case citations are provided.
   - a) [2024] UKSC 0158
     - No idea in Westlaw

${blankIndent}&nbsp;
   - b) [2025] UKUT 00305
     - What were the issues within the case?
       - The main issue was whether counsel should be referred to the BSB.`;

function followingListItems(doc) {
  return ["b) [2025] UKUT 00305", "What were the issues within the case?", "The main issue was whether counsel should be referred to the BSB."].map(text => {
    const pos = listItemPosition(doc, text);
    const $pos = doc.resolve(pos + 1);
    return { text, depth: listDepth(doc, text), attrs: $pos.parent.attrs,
      listType: $pos.node(-1).type.name, listAttrs: $pos.node(-1).attrs };
  });
}

test("case analysis blank body Enter creates the parent bullet then the parent number, one level per press", () => {
  for (const blankIndent of ["       ", "     "]) {
    const editor = harness(caseAnalysisSource(blankIndent));
    const blank = nodePosition(editor.state.doc, "paragraph", node => node.content.size === 0) + 1;
    editor.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, blank)));
    const before = editor.state.doc;
    const text = before.textContent;
    const following = followingListItems(before);
    for (const [depth, type] of [[2, "bullet_list"], [1, "ordered_list"], [0, "doc"]]) {
      assert.equal(editor.run(listCommands(wysiwygSchema).enter), true);
      editor.state.doc.check();
      assert.equal(editor.state.doc.textContent, text);
      assert.deepEqual(followingListItems(editor.state.doc), following);
      assert.equal(selectionListDepth(editor.state), depth);
      assert.equal(editor.state.selection.$from.parent.textContent, "");
      if (depth) {
        assert.equal(editor.state.selection.$from.node(-2).type.name, type);
        assert.equal(editor.state.selection.$from.index(-1), 0);
      }
      assert.ok(parseMarkdown(serializeMarkdown(editor.state.doc)).eq(editor.state.doc));
    }
    for (let index = 0; index < 3; index++) assert.equal(editor.run(undo), true);
    assert.ok(editor.state.doc.eq(before));
    assert.equal(editor.state.selection.from, blank);
    for (let index = 0; index < 3; index++) assert.equal(editor.run(redo), true);
    assert.equal(selectionListDepth(editor.state), 0);
    assert.equal(editor.state.selection.$from.parent.textContent, "");
  }
});

test("case analysis blank body Backspace preserves the blank while removing each remaining list level", () => {
  for (const blankIndent of ["       ", "     "]) {
    const editor = harness(caseAnalysisSource(blankIndent));
    const blank = nodePosition(editor.state.doc, "paragraph", node => node.content.size === 0) + 1;
    editor.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, blank)));
    const before = editor.state.doc;
    const text = before.textContent;
    const following = followingListItems(before);
    const initialDepth = selectionListDepth(editor.state);
    for (let depth = initialDepth - 1; depth >= 0; depth--) {
      assert.equal(editor.run(listCommands(wysiwygSchema).backspace), true);
      editor.state.doc.check();
      assert.equal(editor.state.doc.textContent, text);
      assert.deepEqual(followingListItems(editor.state.doc), following);
      assert.equal(selectionListDepth(editor.state), depth);
      assert.equal(editor.state.selection.$from.parent.textContent, "");
      assert.equal(editor.state.selection.$from.parent.content.size, 0);
      assert.ok(parseMarkdown(serializeMarkdown(editor.state.doc)).eq(editor.state.doc));
    }
    assert.equal(editor.run(listCommands(wysiwygSchema).backspace), true);
    assert.equal(editor.state.selection.$from.parent.textContent, "No idea in Westlaw");
    assert.equal(editor.state.selection.$from.parentOffset, 18);
    assert.equal(editor.state.doc.textContent, text);
    assert.deepEqual(followingListItems(editor.state.doc), following);
    assert.deepEqual(parseMarkdown(serializeMarkdown(editor.state.doc)).toJSON(), editor.state.doc.toJSON(), serializeMarkdown(editor.state.doc));
    for (let index = 0; index <= initialDepth; index++) assert.equal(editor.run(undo), true);
    assert.ok(editor.state.doc.eq(before));
    assert.equal(editor.state.selection.from, blank);
  }
});

test("Backspace preserves a following subtree in the same item, numbered starts, tasks and body attributes", () => {
  const n = wysiwygSchema.nodes;
  const p = (text = "", attrs) => n.paragraph.create(attrs, text ? wysiwygSchema.text(text) : null);
  const li = (text, children = [], attrs) => n.list_item.create(attrs, [p(text), ...children]);
  const original = n.doc.create(null, [n.ordered_list.create({ order: 7 }, [
    li("主项", [n.bullet_list.create(null, [
      li("深项", [p(), n.ordered_list.create({ order: 12 }, [
        li("Dove J", [n.bullet_list.create(null, [li("子任务", [], { checked: false })])], { checked: true, indent: 1 }),
        li("Judge Lindsley"),
      ]), p("后续正文", { textAlign: "right", indent: 2 })]),
      li("下一个问题", [n.bullet_list.create(null, [li("下一回答")])]),
    ])]),
    li("下一个编号"),
  ])]);
  const editor = harness(serializeMarkdown(original));
  assert.deepEqual(editor.state.doc.toJSON(), original.toJSON());
  const blank = nodePosition(original, "paragraph", node => !node.content.size) + 1;
  editor.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, blank)));
  const snapshot = doc => {
    const items = [];
    doc.descendants((node, pos) => {
      if (node.type.name !== "list_item" || !node.firstChild.textContent) return;
      const $pos = doc.resolve(pos + 1);
      const list = $pos.node(-1);
      items.push({ text: node.firstChild.textContent, depth: listDepth(doc, node.firstChild.textContent),
        attrs: node.attrs, type: list.type.name,
        number: list.type.name === "ordered_list" ? list.attrs.order + $pos.index(-1) : null });
    });
    const $body = doc.resolve(textPosition(doc, "后续正文"));
    let depth = 0;
    for (let d = $body.depth; d > 0; d--) if ($body.node(d).type.name.endsWith("_list")) depth++;
    return { items, body: { depth, attrs: $body.parent.attrs } };
  };
  const before = snapshot(original);
  for (const depth of [1, 0]) {
    assert.equal(editor.run(listCommands(wysiwygSchema).backspace), true);
    assert.equal(selectionListDepth(editor.state), depth);
    assert.equal(editor.state.selection.$from.parent.content.size, 0);
    assert.deepEqual(snapshot(editor.state.doc), before);
    assert.ok(parseMarkdown(serializeMarkdown(editor.state.doc)).eq(editor.state.doc));
    editor.state.doc.check();
  }
  assert.equal(editor.run(listCommands(wysiwygSchema).backspace), true);
  assert.equal(editor.state.selection.$from.parent.textContent, "深项");
  assert.deepEqual(snapshot(editor.state.doc), before);
  assert.ok(parseMarkdown(serializeMarkdown(editor.state.doc)).eq(editor.state.doc));
  for (let i = 0; i < 3; i++) assert.equal(editor.run(undo), true);
  assert.deepEqual(editor.state.doc.toJSON(), original.toJSON());
  assert.equal(editor.state.selection.from, blank);
});

test("empty body Enter consumes visual indentation before exiting its containing list", () => {
  activeEditor = new MinimalWysiwygEditor(document.getElementById("host"), "- 标题\n\n  &nbsp;<!-- infinite-editor:indent=2 -->\n- 后项");
  const blank = nodePosition(activeEditor.state.doc, "paragraph", node => node.content.size === 0) + 1;
  activeEditor.view.dispatch(activeEditor.state.tr.setSelection(TextSelection.create(activeEditor.state.doc, blank)));
  for (const indent of [1, 0]) {
    keydown(activeEditor, "Enter");
    assert.equal(activeEditor.state.selection.$from.parent.attrs.indent, indent);
    assert.equal(selectionListDepth(activeEditor.state), 1);
    assert.equal(activeEditor.state.selection.$from.parent.content.size, 0);
  }
  keydown(activeEditor, "Enter");
  assert.equal(selectionListDepth(activeEditor.state), 0);
  assert.equal(activeEditor.state.selection.$from.parent.content.size, 0);
});

test("Backspace deletes a selection before considering indentation or list boundaries", () => {
  const editor = harness("- 标题\n\n  前中后<!-- infinite-editor:indent=2 -->");
  const pos = textPosition(editor.state.doc, "前中后", 1);
  editor.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, pos, pos + 1)));
  assert.equal(editor.run(listCommands(wysiwygSchema).backspace), true);
  assert.equal(editor.state.selection.$from.parent.textContent, "前后");
  assert.equal(editor.state.selection.$from.parent.attrs.indent, 2);
  assert.equal(selectionListDepth(editor.state), 1);
});

test("Backspace on an empty marker enters body text; empty body Enter exits its list", () => {
  activeEditor = new MinimalWysiwygEditor(document.getElementById("host"), "- 标题\n- 后项");
  activeEditor.view.dispatch(activeEditor.state.tr.setSelection(TextSelection.create(
    activeEditor.state.doc, textPosition(activeEditor.state.doc, "标题", 2),
  )));
  keydown(activeEditor, "Enter");
  assert.equal(activeEditor.state.doc.firstChild.childCount, 3);
  keydown(activeEditor, "Backspace");
  assert.equal(activeEditor.state.doc.firstChild.childCount, 2);
  assert.equal(activeEditor.state.selection.$from.node(-1).firstChild.textContent, "标题");
  activeEditor.view.dispatch(activeEditor.state.tr.insertText("正文"));
  keydown(activeEditor, "Enter");
  activeEditor.view.dispatch(activeEditor.state.tr.insertText("第二段"));
  keydown(activeEditor, "Enter");
  assert.equal(activeEditor.state.doc.firstChild.childCount, 2);
  assert.deepEqual(activeEditor.state.doc.firstChild.firstChild.content.content.map(node => node.textContent), ["标题", "正文", "第二段", ""]);
  assert.equal(listDepth(activeEditor.state.doc, "后项"), 1);
  assert.ok(parseMarkdown(activeEditor.getMarkdown()).eq(activeEditor.state.doc));
  const before = activeEditor.state.doc;
  keydown(activeEditor, "Enter");
  assert.equal(selectionListDepth(activeEditor.state), 0);
  assert.equal(activeEditor.state.selection.$from.parent.textContent, "");
  assert.equal(activeEditor.state.doc.firstChild.firstChild.childCount, 3);
  assert.equal(undo(activeEditor.state, tr => activeEditor.view.dispatch(tr)), true);
  assert.ok(activeEditor.state.doc.eq(before));
});

test("Enter splits selected body text inside the same item and Backspace rejoins it", () => {
  const editor = harness("- 标题\n\n  前中后\n- 后项");
  const from = textPosition(editor.state.doc, "前中后", 1);
  editor.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, from, from + 1)));
  const commands = listCommands(wysiwygSchema);
  assert.equal(editor.run(commands.enter), true);
  assert.equal(editor.state.doc.firstChild.childCount, 2);
  assert.deepEqual(editor.state.doc.firstChild.firstChild.content.content.map(node => node.textContent), ["标题", "前", "后"]);
  assert.equal(editor.run(commands.backspace), true);
  assert.deepEqual(editor.state.doc.firstChild.firstChild.content.content.map(node => node.textContent), ["标题", "前后"]);
  assert.equal(editor.state.selection.$from.parentOffset, 1);
});

test("Backspace at paragraph start deletes visual indentation one level at a time", () => {
  const editor = harness("正文");
  editor.run(listCommands(wysiwygSchema).indent);
  const before = editor.state.doc;
  assert.equal(editor.run(listCommands(wysiwygSchema).backspace), true);
  assert.equal(editor.state.doc.firstChild.attrs.indent, 0);
  assert.equal(editor.state.doc.textContent, before.textContent);
  assert.equal(editor.run(listCommands(wysiwygSchema).backspace), false);
});

test("Enter in a list item's fenced code body still inserts a code newline", () => {
  activeEditor = new MinimalWysiwygEditor(document.getElementById("host"), "- 标题\n\n  ```rust\n  abc\n  ```");
  activeEditor.view.dispatch(activeEditor.state.tr.setSelection(TextSelection.create(
    activeEditor.state.doc, textPosition(activeEditor.state.doc, "abc", 1),
  )));
  keydown(activeEditor, "Enter");
  assert.equal(activeEditor.state.doc.firstChild.firstChild.child(1).textContent, "a\nbc");
  assert.equal(activeEditor.state.doc.firstChild.childCount, 1);
});

test("EditorView keydown routes Tab and Shift+Tab through list transactions", () => {
  activeEditor = new MinimalWysiwygEditor(document.getElementById("host"), nestedListMarkdown);
  activeEditor.view.dispatch(activeEditor.state.tr.setSelection(TextSelection.create(
    activeEditor.state.doc,
    textPosition(activeEditor.state.doc, "A.1.1"),
  )));

  const outdent = keydown(activeEditor, "Tab", { shiftKey: true });
  assert.equal(outdent.dispatched, false);
  assert.equal(outdent.event.defaultPrevented, true);
  assert.equal(listDepth(activeEditor.state.doc, "A.1.1"), 2);

  const indent = keydown(activeEditor, "Tab");
  assert.equal(indent.dispatched, false);
  assert.equal(indent.event.defaultPrevented, true);
  assert.equal(listDepth(activeEditor.state.doc, "A.1.1"), 3);
  assert.equal(listDepth(activeEditor.state.doc, "A.1.2"), 4);
});

test("Tab indents ordinary paragraphs and headings, preserves a reverse selection, and undoes in one step", () => {
  const editor = harness("甲段\n\n## 乙段\n\n丙段");
  const before = editor.state.doc;
  const anchor = textPosition(before, "乙段", 1);
  const head = textPosition(before, "甲段", 1);
  editor.dispatch(editor.state.tr.setSelection(TextSelection.create(before, anchor, head)));
  const commands = listCommands(wysiwygSchema);
  assert.equal(editor.run(commands.indent), true);
  assert.deepEqual(editor.state.doc.content.content.map(node => node.attrs.indent), [1, 1, 0]);
  assert.equal(editor.state.selection.anchor, anchor);
  assert.equal(editor.state.selection.head, head);
  assert.ok(parseMarkdown(serializeMarkdown(editor.state.doc)).eq(editor.state.doc));
  assert.equal(editor.run(undo), true);
  assert.ok(editor.state.doc.eq(before));
  assert.equal(editor.run(redo), true);
  assert.equal(editor.run(commands.outdent), true);
  assert.ok(editor.state.doc.eq(before));
});

test("Tab excludes an unselected paragraph at a selection endpoint", () => {
  const editor = harness("甲\n\n乙\n\n丙");
  editor.dispatch(editor.state.tr.setSelection(TextSelection.create(
    editor.state.doc, textPosition(editor.state.doc, "甲"), textPosition(editor.state.doc, "丙"),
  )));
  editor.run(listCommands(wysiwygSchema).indent);
  assert.deepEqual(editor.state.doc.content.content.map(node => node.attrs.indent), [1, 1, 0]);
});

for (const marker of ["-", "1.", "- [x]"]) {
  test(`Tab handles the first ${marker} item without losing its marker or focus`, () => {
    activeEditor = new MinimalWysiwygEditor(document.getElementById("host"), `${marker} 甲\n${marker} 乙`);
    activeEditor.view.focus();
    activeEditor.view.dispatch(activeEditor.state.tr.setSelection(TextSelection.create(
      activeEditor.state.doc, textPosition(activeEditor.state.doc, "甲"),
    )));
    assert.equal(keydown(activeEditor, "Tab").event.defaultPrevented, true);
    assert.equal(activeEditor.state.doc.firstChild.firstChild.attrs.indent, 1);
    assert.equal(activeEditor.state.doc.firstChild.lastChild.attrs.indent, 0);
    assert.ok(activeEditor.view.hasFocus());
    assert.equal(activeEditor.view.dom.querySelector("li").style.marginInlineStart, "2em");
    assert.ok(parseMarkdown(activeEditor.getMarkdown()).eq(activeEditor.state.doc));
    assert.equal(keydown(activeEditor, "Tab", { shiftKey: true }).event.defaultPrevented, true);
    assert.equal(activeEditor.state.doc.firstChild.firstChild.attrs.indent, 0);
  });
}

test("selected sibling list items indent together and keep their selection through repeated Tab", () => {
  const editor = harness("- 父\n- 甲\n- 乙\n- 丙");
  editor.dispatch(editor.state.tr.setSelection(TextSelection.create(
    editor.state.doc, textPosition(editor.state.doc, "甲"), textPosition(editor.state.doc, "乙", 1),
  )));
  const commands = listCommands(wysiwygSchema);
  editor.run(commands.indent);
  assert.equal(listDepth(editor.state.doc, "甲"), 2);
  assert.equal(listDepth(editor.state.doc, "乙"), 2);
  assert.equal(listDepth(editor.state.doc, "丙"), 1);
  assert.equal(editor.state.doc.textBetween(editor.state.selection.from, editor.state.selection.to, "|"), "甲|乙");
  // These are now the first siblings: another Tab uses their visual indent.
  editor.run(commands.indent);
  for (const label of ["甲", "乙"]) assert.equal(editor.state.doc.nodeAt(listItemPosition(editor.state.doc, label)).attrs.indent, 1);
  editor.run(commands.outdent);
  editor.run(commands.outdent);
  assert.equal(listDepth(editor.state.doc, "甲"), 1);
  assert.equal(listDepth(editor.state.doc, "乙"), 1);
  assert.equal(editor.state.doc.textBetween(editor.state.selection.from, editor.state.selection.to, "|"), "甲|乙");
});

test("a selection spanning body text and different lists moves every selected block once", () => {
  const editor = harness("正文\n\n- 父\n  - 子\n- 后\n\n结束\n\n1. 编号\n2. 下项");
  const before = editor.state.doc;
  editor.dispatch(editor.state.tr.setSelection(TextSelection.create(
    before, textPosition(before, "正文", 1), textPosition(before, "编号", 1),
  )));
  const commands = listCommands(wysiwygSchema);
  editor.run(commands.indent);
  assert.equal(editor.state.doc.firstChild.attrs.indent, 1);
  assert.equal(editor.state.doc.child(2).attrs.indent, 1);
  assert.equal(editor.state.doc.nodeAt(listItemPosition(editor.state.doc, "父")).attrs.indent, 1);
  assert.equal(editor.state.doc.nodeAt(listItemPosition(editor.state.doc, "子")).attrs.indent, 0);
  assert.equal(editor.state.doc.nodeAt(listItemPosition(editor.state.doc, "编号")).attrs.indent, 1);
  assert.equal(editor.state.doc.nodeAt(listItemPosition(editor.state.doc, "下项")).attrs.indent, 0);
  editor.run(commands.outdent);
  assert.ok(editor.state.doc.eq(before));
  editor.run(undo);
  editor.run(undo);
  assert.ok(editor.state.doc.eq(before));
});

test("Tab handles selected items from different nested list depths", () => {
  const editor = harness(nestedListMarkdown);
  editor.dispatch(editor.state.tr.setSelection(TextSelection.create(
    editor.state.doc, textPosition(editor.state.doc, "A.1.1"), textPosition(editor.state.doc, "A.2", 3),
  )));
  const commands = listCommands(wysiwygSchema);
  editor.run(commands.indent);
  assert.equal(listDepth(editor.state.doc, "A.2"), 3);
  assert.equal(editor.state.doc.nodeAt(listItemPosition(editor.state.doc, "A.1.1")).attrs.indent, 1);
  assert.equal(editor.state.doc.nodeAt(listItemPosition(editor.state.doc, "A.1.2")).attrs.indent, 1);
  editor.run(undo);
  assert.equal(serializeMarkdown(editor.state.doc), nestedListMarkdown);
});

test("Enter on an empty marker exits exactly one list level", () => {
  for (const source of ["- 临时\n- 后", "- 前\n- 临时\n- 后", "- 前\n- 临时", "- 父\n  - 临时\n  - 后", "- 父\n  - 前\n  - 临时\n  - 后", "- 父\n  - 前\n  - 临时"]) {
    const editor = harness(source);
    editor.select("临时");
    const depth = selectionListDepth(editor.state);
    const pos = editor.state.selection.from;
    editor.dispatch(editor.state.tr.delete(pos, pos + 2));
    assert.equal(editor.run(listCommands(wysiwygSchema).enter), true, source);
    assert.equal(editor.state.selection.$from.parent.content.size, 0, source);
    assert.equal(selectionListDepth(editor.state), depth - 1, source);
    if (depth > 1) assert.equal(editor.state.selection.$from.index(-1), 0, source);
    if (source.includes("后")) assert.equal(listDepth(editor.state.doc, "后"), source.startsWith("- 父") ? 2 : 1);
    assert.equal(editor.run(undo), true);
  }
});

test("Backspace removes visual indent, then marker, then paragraph boundary in separate presses", () => {
  const editor = harness("前\n\n- 项\n- 后");
  const commands = listCommands(wysiwygSchema);
  editor.select("项");
  editor.run(commands.indent);
  assert.equal(editor.state.doc.child(1).firstChild.attrs.indent, 1);
  assert.equal(editor.run(commands.backspace), true);
  assert.equal(editor.state.doc.child(1).firstChild.attrs.indent, 0);
  assert.equal(editor.state.selection.$from.parent.textContent, "项");
  assert.equal(editor.run(commands.backspace), true);
  assert.equal(editor.state.doc.child(1).type.name, "paragraph");
  assert.equal(editor.state.doc.child(1).textContent, "项");
  assert.equal(editor.run(commands.backspace), true);
  assert.equal(editor.state.doc.firstChild.type.name, "paragraph");
  assert.equal(editor.state.doc.firstChild.textContent, "前项");
  assert.equal(editor.state.selection.$from.parentOffset, 1);
  editor.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 1, 3)));
  assert.equal(editor.run(commands.backspace), true);
  assert.equal(editor.state.doc.firstChild.textContent, "");
});

test("Enter inherits body and task indentation while resetting the new task checkbox", () => {
  for (const source of ["前后", "- [x] 前后"]) {
    activeEditor?.destroy();
    activeEditor = new MinimalWysiwygEditor(document.getElementById("host"), source);
    activeEditor.view.dispatch(activeEditor.state.tr.setSelection(TextSelection.create(
      activeEditor.state.doc, textPosition(activeEditor.state.doc, "前后", 1),
    )));
    keydown(activeEditor, "Tab");
    keydown(activeEditor, "Enter");
    const doc = activeEditor.state.doc;
    if (source.startsWith("-")) {
      assert.deepEqual(doc.firstChild.content.content.map(node => [node.attrs.indent, node.attrs.checked]), [[1, true], [1, false]]);
    } else assert.deepEqual(doc.content.content.map(node => node.attrs.indent), [1, 1]);
    assert.ok(parseMarkdown(activeEditor.getMarkdown()).eq(doc));
  }
});

test("Shift+Tab at the body boundary is consumed without an empty history entry", () => {
  activeEditor = new MinimalWysiwygEditor(document.getElementById("host"), "正文");
  assert.equal(keydown(activeEditor, "Tab", { shiftKey: true }).event.defaultPrevented, true);
  assert.equal(undo(activeEditor.state), false);
  assert.equal(activeEditor.getMarkdown(), "正文");
});

test("code block Tab indents selected lines and Shift+Tab restores their text", () => {
  const editor = harness("```rust\nfirst\nsecond\nthird\n```");
  const before = editor.state.doc;
  editor.dispatch(editor.state.tr.setSelection(TextSelection.create(before, 1, 14)));
  const commands = listCommands(wysiwygSchema);
  editor.run(commands.indent);
  assert.equal(editor.state.doc.firstChild.textContent, "  first\n  second\nthird");
  editor.run(commands.outdent);
  assert.ok(editor.state.doc.eq(before));
});

test("combined alignment and indentation metadata preserves text and source position mappings", () => {
  const source = "甲<!-- infinite-editor:align=center --><!-- infinite-editor:indent=2 -->\n\n* 乙<!-- infinite-editor:list-indent=1 -->\n\n丙";
  const ast = remarkReferenceBackend.parse(source);
  const doc = parseMarkdown(source);
  assert.equal(doc.firstChild.attrs.indent, 2);
  assert.equal(doc.firstChild.attrs.textAlign, "center");
  assert.equal(doc.textContent, "甲乙丙");
  const mapper = new MarkdownPositionMapper(ast, doc, source);
  for (const text of ["甲", "乙", "丙"]) {
    assert.equal(mapper.sourceToProseMirror(source.indexOf(text)), textPosition(doc, text));
    assert.equal(mapper.proseMirrorToSource(textPosition(doc, text)), source.indexOf(text));
  }
  assert.ok(parseMarkdown(serializeMarkdown(doc)).eq(doc));
});

test("an empty indented paragraph does not steal the next paragraph's source mapping", () => {
  const source = "&nbsp;<!-- infinite-editor:indent=1 -->\n\n后段";
  const doc = parseMarkdown(source);
  assert.equal(doc.firstChild.textContent, "");
  const mapper = new MarkdownPositionMapper(remarkReferenceBackend.parse(source), doc, source);
  assert.equal(mapper.sourceToProseMirror(source.indexOf("后段")), textPosition(doc, "后段"));
  assert.equal(mapper.proseMirrorToSource(textPosition(doc, "后段")), source.indexOf("后段"));
});

test("EditorView keydown routes Enter and Backspace through structural transactions", () => {
  activeEditor = new MinimalWysiwygEditor(
    document.getElementById("host"),
    "- 父项\n  - 子项\n  - 后续\n- B",
  );
  activeEditor.view.dispatch(activeEditor.state.tr.setSelection(TextSelection.create(
    activeEditor.state.doc,
    textPosition(activeEditor.state.doc, "子项", 1),
  )));

  const enter = keydown(activeEditor, "Enter");
  assert.equal(enter.dispatched, false);
  assert.equal(enter.event.defaultPrevented, true);
  assert.equal(activeEditor.getMarkdown(), "* 父项\n  * 子\n  * 项\n  * 后续\n* B");

  activeEditor.view.dispatch(activeEditor.state.tr.setSelection(TextSelection.create(
    activeEditor.state.doc,
    textPosition(activeEditor.state.doc, "项"),
  )));
  const backspace = keydown(activeEditor, "Backspace");
  assert.equal(backspace.dispatched, false);
  assert.equal(backspace.event.defaultPrevented, true);
  assert.equal(activeEditor.getMarkdown(), "* 父项\n  * 子\n\n    项\n  * 后续\n* B");
  assert.equal(activeEditor.state.selection.$from.parent.textContent, "项");
  assert.equal(activeEditor.state.selection.$from.parentOffset, 0);
});

test("Shift+Enter inserts a hard break and Ctrl+Enter inserts a page break", () => {
  activeEditor = new MinimalWysiwygEditor(document.getElementById("host"), "前后");
  activeEditor.view.dispatch(activeEditor.state.tr.setSelection(TextSelection.create(
    activeEditor.state.doc,
    textPosition(activeEditor.state.doc, "前后", 1),
  )));

  const hardBreak = keydown(activeEditor, "Enter", { shiftKey: true });
  assert.equal(hardBreak.event.defaultPrevented, true);
  assert.equal(activeEditor.getMarkdown(), "前  \n后");

  const pageBreak = keydown(activeEditor, "Enter", { ctrlKey: true });
  assert.equal(pageBreak.event.defaultPrevented, true);
  assert.equal(nodePosition(activeEditor.state.doc, "page_break") > 0, true);
});

test("empty paragraphs survive Markdown serialization and reopening", () => {
  const paragraph = wysiwygSchema.nodes.paragraph;
  const documentNode = wysiwygSchema.nodes.doc.create(null, [
    paragraph.create(null, wysiwygSchema.text("第一段")),
    paragraph.create(),
    paragraph.create(),
    paragraph.create(null, wysiwygSchema.text("第二段")),
  ]);
  const markdown = serializeMarkdown(documentNode);
  const reopened = parseMarkdown(markdown);

  assert.equal(markdown.match(/&nbsp;/gu)?.length, 2);
  assert.equal(reopened.childCount, 4);
  assert.equal(reopened.child(1).childCount, 0);
  assert.equal(reopened.child(2).childCount, 0);
});

test("composition protects Chinese IME text from external document replacement", async () => {
  const compositionStates = [];
  activeEditor = new MinimalWysiwygEditor(document.getElementById("host"), "前", {
    onCompositionChange: (active) => compositionStates.push(active),
  });
  const paragraph = activeEditor.view.dom.querySelector("p");
  const text = paragraph.firstChild;
  const selection = document.getSelection();
  const range = document.createRange();
  range.setStart(text, 1);
  range.collapse(true);
  selection.removeAllRanges();
  selection.addRange(range);

  paragraph.dispatchEvent(new CompositionEvent("compositionstart", {
    bubbles: true,
    data: "",
  }));
  assert.equal(activeEditor.compositionActive, true);
  assert.equal(activeEditor.view.composing, true);
  assert.equal(activeEditor.setMarkdown("不应覆盖"), false);
  assert.equal(activeEditor.getMarkdown(), "前");

  text.data = "前中文";
  const composedRange = document.createRange();
  composedRange.setStart(text, text.data.length);
  composedRange.collapse(true);
  selection.removeAllRanges();
  selection.addRange(composedRange);
  paragraph.dispatchEvent(new InputEvent("input", {
    bubbles: true,
    data: "中文",
    inputType: "insertCompositionText",
  }));
  paragraph.dispatchEvent(new CompositionEvent("compositionend", {
    bubbles: true,
    data: "中文",
  }));
  await flushDomObserver();

  assert.deepEqual(compositionStates, [true, false]);
  assert.equal(activeEditor.view.composing, false);
  assert.equal(activeEditor.getMarkdown(), "前中文");
  assert.equal(activeEditor.setMarkdown("完成后可替换"), true);
  assert.equal(activeEditor.getMarkdown(), "完成后可替换");
});

test("HTML paste keeps Markdown formatting without importing fonts", () => {
  activeEditor = new MinimalWysiwygEditor(document.getElementById("host"), "");
  activeEditor.view.pasteHTML(
    '<p style="font-family:Arial"><span style="font-size:24px;font-weight:700">粗体</span>'
    + ' <i>斜体</i> <a href="https://example.com">链接</a></p>',
    new Event("paste"),
  );
  assert.equal(activeEditor.getMarkdown(), "**粗体** *斜体* [链接](https://example.com)");
});

test("HTML paste removes fonts inside table cells while keeping bold text", () => {
  activeEditor = new MinimalWysiwygEditor(document.getElementById("host"), "");
  activeEditor.view.pasteHTML(
    '<table><tr><td><strong style="font-family:Arial;font-size:18pt">表格</strong></td></tr></table>',
    new Event("paste"),
  );
  assert.ok(activeEditor.view.dom.querySelector("td strong"));
  assert.doesNotMatch(activeEditor.getMarkdown(), /font-family|font-size/u);
});

test("plain text pasted inside a formatted run inherits the destination font", () => {
  activeEditor = new MinimalWysiwygEditor(document.getElementById("host"), '<span style="font-family:Arial">前后</span>');
  const { state, view } = activeEditor;
  view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, textPosition(state.doc, "前后", 1))));
  view.pasteText("中", new Event("paste"));
  assert.equal(activeEditor.getMarkdown(), '<span style="font-family:Arial">前中后</span>');
});

test("plain-text copy/paste uses the EditorView transaction pipeline", () => {
  activeEditor = new MinimalWysiwygEditor(document.getElementById("host"), "前后");
  activeEditor.view.dispatch(activeEditor.state.tr.setSelection(TextSelection.create(
    activeEditor.state.doc,
    textPosition(activeEditor.state.doc, "前后", 1),
  )));
  const event = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", {
    value: {
      files: [],
      getData: (type) => type === "text/plain" ? "中文" : "",
      types: ["text/plain"],
    },
  });

  assert.equal(activeEditor.view.dom.dispatchEvent(event), false);
  assert.equal(event.defaultPrevented, true);
  assert.equal(activeEditor.getMarkdown(), "前中文后");

  const start = textPosition(activeEditor.state.doc, "前中文后");
  activeEditor.view.dispatch(activeEditor.state.tr.setSelection(TextSelection.create(
    activeEditor.state.doc,
    start + 1,
    start + 3,
  )));
  const copied = {};
  const copy = new Event("copy", { bubbles: true, cancelable: true });
  Object.defineProperty(copy, "clipboardData", {
    value: {
      clearData: () => {},
      setData: (type, value) => { copied[type] = value; },
    },
  });
  assert.equal(activeEditor.view.dom.dispatchEvent(copy), false);
  assert.equal(copy.defaultPrevented, true);
  assert.equal(copied["text/plain"], "中文");
});

test("copying an atomic image exposes Markdown instead of rendered DOM text", () => {
  activeEditor = new MinimalWysiwygEditor(
    document.getElementById("host"),
    '前![图片](document.assets/a.png "标题")后',
  );
  const position = nodePosition(activeEditor.state.doc, "image");
  activeEditor.view.dispatch(activeEditor.state.tr.setSelection(
    NodeSelection.create(activeEditor.state.doc, position),
  ));
  const copied = {};
  const copy = new Event("copy", { bubbles: true, cancelable: true });
  Object.defineProperty(copy, "clipboardData", {
    value: {
      clearData: () => {},
      setData: (type, value) => { copied[type] = value; },
    },
  });

  assert.equal(activeEditor.view.dom.dispatchEvent(copy), false);
  assert.equal(copy.defaultPrevented, true);
  assert.equal(copied["text/plain"], '![图片](document.assets/a.png "标题")');
});

test("line boundaries paginate one paragraph over several pages", () => {
  const lines = Array.from({ length: 125 }, (_, index) => ({
    position: index === 0 ? 0 : index * 10 + 1,
    top: index * 20,
    bottom: (index + 1) * 20,
  }));
  assert.deepEqual(calculatePaginationLayout(lines, 900, 200), {
    boundaries: [
      { position: 451, height: 200, kind: "automatic" },
      { position: 901, height: 200, kind: "automatic" },
    ],
    tailHeight: 200,
  });
});

test("paragraph and table pagination preserve document, selection, and undo history", () => {
  const editor = new MinimalWysiwygEditor(document.getElementById("host"), "**长段落测试**\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |");
  activeEditor = editor;
  const before = editor.state.doc;
  const selection = editor.state.selection;
  const row = nodePosition(before, "table_row");
  setPaginationBoundaries(editor.view, [
    { position: 3, height: 200 },
    { position: row, height: 250, placement: "row", columns: 2 },
  ]);
  assert.equal(editor.state.doc.eq(before), true);
  assert.equal(editor.state.selection.eq(selection), true);
  assert.equal(editor.view.dom.querySelectorAll("tr.infinite-pm-table-gap > td").length, 1);
  assert.equal(editor.view.dom.querySelector("tr.infinite-pm-table-gap > td").colSpan, 2);
  assert.equal(undo(editor.state, editor.view.dispatch), false);
  setPaginationBoundaries(editor.view, []);
  assert.equal(editor.view.dom.querySelectorAll(".infinite-pm-page-gap").length, 0);
});

function typeMarkdown(editor, text) {
  for (const character of text) {
    const { from, to } = editor.state.selection;
    let handled = false;
    editor.view.someProp("handleTextInput", handler => {
      handled = handler(editor.view, from, to, character);
      return handled;
    });
    if (!handled) editor.view.dispatch(editor.state.tr.insertText(character, from, to));
  }
}

test("typing Markdown delimiters creates inline formatting and ends the mark", () => {
  for (const [source, expected] of [
    ['**中文粗体**', ['strong']], ['__中文粗体__', ['strong']],
    ['*斜体*', ['em']], ['_斜体_', ['em']],
    ['***组合***', ['em', 'strong']], ['___组合___', ['em', 'strong']],
    ['~~删除~~', ['strike']], ['`代码`', ['code']],
  ]) {
    activeEditor?.destroy();
    const editor = new MinimalWysiwygEditor(document.getElementById('host'), '');
    activeEditor = editor;
    typeMarkdown(editor, source);
    const node = editor.state.doc.firstChild.firstChild;
    assert.deepEqual(node.marks.map(mark => mark.type.name).sort(), expected.slice().sort(), source);
    assert.equal(node.text, source.replace(/[*_~`]/gu, ''), source);
    typeMarkdown(editor, '后');
    assert.equal(editor.state.doc.firstChild.lastChild.text, '后');
    assert.equal(editor.state.doc.firstChild.lastChild.marks.length, 0);
  }
});

test("Markdown inline input respects escapes, incomplete markers, and code", () => {
  for (const source of ['\\**原样**', '**未完成*', 'snake_case_name', '** 空格 **']) {
    activeEditor?.destroy();
    const editor = new MinimalWysiwygEditor(document.getElementById('host'), '');
    activeEditor = editor;
    typeMarkdown(editor, source);
    assert.equal(editor.state.doc.textContent, source);
    assert.equal(editor.state.doc.firstChild.firstChild.marks.length, 0);
  }
  activeEditor?.destroy();
  const editor = new MinimalWysiwygEditor(document.getElementById('host'), '```\n\n```');
  activeEditor = editor;
  typeMarkdown(editor, '**原样**');
  assert.equal(editor.state.doc.firstChild.type.name, 'code_block');
  assert.equal(editor.state.doc.textContent, '**原样**');
});

test("Backspace restores the literal Markdown after automatic formatting", () => {
  const editor = new MinimalWysiwygEditor(document.getElementById('host'), '');
  activeEditor = editor;
  typeMarkdown(editor, '**恢复**');
  editor.view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true }));
  assert.equal(editor.state.doc.textContent, '**恢复**');
  assert.equal(editor.state.doc.firstChild.firstChild.marks.length, 0);
});

test("inline input preserves existing marks and literal Markdown inside code spans", () => {
  const editor = new MinimalWysiwygEditor(document.getElementById('host'), '');
  activeEditor = editor;
  typeMarkdown(editor, '**粗体 *斜体* 继续**');
  const paragraph = editor.state.doc.firstChild;
  assert.equal(paragraph.textContent, '粗体 斜体 继续');
  assert.deepEqual(paragraph.child(1).marks.map(mark => mark.type.name).sort(), ['em', 'strong']);
  typeMarkdown(editor, ' `**原样星号**`');
  assert.equal(editor.state.doc.firstChild.lastChild.text, '**原样星号**');
  assert.equal(editor.state.doc.firstChild.lastChild.marks[0].type.name, 'code');
});

test("a committed Chinese input chunk can complete Markdown formatting", () => {
  const editor = new MinimalWysiwygEditor(document.getElementById('host'), '');
  activeEditor = editor;
  let handled = false;
  editor.view.someProp('handleTextInput', handler => {
    handled = handler(editor.view, 1, 1, '**中文输入**');
    return handled;
  });
  assert.equal(handled, true);
  assert.equal(editor.state.doc.textContent, '中文输入');
  assert.equal(editor.state.doc.firstChild.firstChild.marks[0].type.name, 'strong');
});

test("typing paired dollars creates a formula and preserves raw TeX through source mode", () => {
  const editor = new MinimalWysiwygEditor(document.getElementById('host'), '');
  activeEditor = editor;
  const tex = String.raw`H_1=\liminf_{n\to\infty}(p_{n+1}-p_n)\le 186`;
  typeMarkdown(editor, '相邻素数 ' + '$' + tex);
  assert.equal(editor.state.doc.firstChild.firstChild.marks.length, 0);
  typeMarkdown(editor, '$');
  const formula = editor.state.doc.firstChild.lastChild;
  assert.equal(formula.type.name, 'math_inline');
  assert.equal(formula.attrs.value, tex);
  typeMarkdown(editor, '，后续正文');
  const before = editor.state.doc;
  for (let i = 0; i < 3; i++) {
    const source = editor.getMarkdown();
    assert.equal(source, '相邻素数 $' + tex + '$，后续正文');
    editor.setMarkdown(source);
    assert.equal(editor.state.doc.eq(before), true);
  }
});

test("math input handles display formulas, escapes, code, and TeX mark characters", () => {
  for (const [source, type, value] of [
    [String.raw`$a_i*b_j*+c_k$`, 'math_inline', 'a_i*b_j*+c_k'],
    [String.raw`$\text{price: \$5}$`, 'math_inline', String.raw`\text{price: \$5}`],
    [String.raw`$$\frac{a_1}{b_2}$$`, 'math_block', String.raw`\frac{a_1}{b_2}`],
  ]) {
    activeEditor?.destroy();
    const editor = new MinimalWysiwygEditor(document.getElementById('host'), '');
    activeEditor = editor;
    typeMarkdown(editor, source);
    const formula = type === 'math_block' ? editor.state.doc.firstChild : editor.state.doc.firstChild.firstChild;
    assert.equal(formula.type.name, type, source);
    assert.equal(formula.attrs.value, value, source);
    const saved = editor.getMarkdown();
    editor.setMarkdown(saved);
    assert.equal(editor.getMarkdown(), saved);
    const restored = type === 'math_block' ? editor.state.doc.firstChild : editor.state.doc.firstChild.firstChild;
    assert.equal(restored.type.name, type);
    assert.equal(restored.attrs.value, value);
  }
  for (const source of [String.raw`\$x$`, '$未闭合', '`$x$`']) {
    activeEditor?.destroy();
    const editor = new MinimalWysiwygEditor(document.getElementById('host'), '');
    activeEditor = editor;
    typeMarkdown(editor, source);
    assert.equal(editor.view.dom.querySelector('.math-inline'), null);
  }
});

test("literal dollar signs and backslashes survive serialization without becoming formulas", () => {
  const text = String.raw`原样 $H_1=\liminf_{n\to\infty}(p_{n+1}-p_n)\le 186$，价格 $5`;
  const doc = wysiwygSchema.nodes.doc.create(null, [
    wysiwygSchema.nodes.paragraph.create(null, wysiwygSchema.text(text)),
  ]);
  const source = serializeMarkdown(doc);
  assert.ok(source.includes('\\$H'));
  assert.equal(parseMarkdown(source).eq(doc), true);
});

test("Backspace undoes automatic math conversion without losing TeX", () => {
  const editor = new MinimalWysiwygEditor(document.getElementById('host'), '');
  activeEditor = editor;
  const source = String.raw`$\frac{x_1}{y_2}$`;
  typeMarkdown(editor, source);
  editor.view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true }));
  assert.equal(editor.state.doc.textContent, source);
  assert.equal(editor.view.dom.querySelector('.math-inline'), null);
});


test("outline navigation distinguishes duplicate headings without changing content", () => {
  const host = document.createElement("div");
  host.id = "outline-test-host";
  const bridge = document.createElement("textarea");
  bridge.id = "outline-test-bridge";
  document.body.append(host, bridge);
  const api = installWysiwygBridge({ dispatchEvent() {} });
  const markdown = "# Same\n\nparagraph\n\n## Same\n";
  try {
    assert.equal(api.mount({ host_id: host.id, bridge_id: bridge.id, ast: remarkReferenceBackend.parse(markdown), markdown, document_revision: 1, edit_revision: 0 }).ok, true);
    assert.equal(api.navigateHeading(host.id, 1), true);
    const selection = window.getSelection();
    assert.equal(selection.anchorNode.parentElement.closest("h2")?.textContent, "Same");
    assert.equal(host.querySelectorAll("h1, h2").length, 2);
    assert.equal(api.navigateHeading(host.id, 8), false);
  } finally {
    api.destroy(host.id);
    host.remove();
    bridge.remove();
  }
});

test('late mount and destroy callbacks cannot replace or destroy a newer mounted rich editor', () => {
  const host = document.createElement('div'); host.id = 'lease-host';
  const bridge = document.createElement('textarea'); bridge.id = 'lease-bridge';
  document.body.append(host, bridge);
  const api = installWysiwygBridge({ dispatchEvent() {} });
  const config = { host_id: host.id, bridge_id: bridge.id, markdown: '当前正文',
    ast: remarkReferenceBackend.parse('当前正文'), document_revision: 1, mount_id: 100 };
  try {
    assert.equal(api.mount(config).ok, true);
    assert.equal(api.mount({ ...config, mount_id: 101 }).ok, true);
    assert.equal(api.destroy(host.id, 100).stale, true);
    assert.equal(api.mount(config).cancelled, true);
    assert.ok(host.querySelector('.ProseMirror[contenteditable="true"]'));
    assert.equal(api.insertText(host.id, '新编辑').ok, true);
    assert.ok(api.prepareModeSwitch(host.id).markdown.includes('新编辑'));
  } finally { api.destroy(host.id); host.remove(); bridge.remove(); }
});

test("toolbar clipboard insertion replaces the editor selection and serializes images", () => {
  const host = document.createElement("div");
  host.id = "clipboard-toolbar-host";
  const bridge = document.createElement("textarea");
  bridge.id = "clipboard-toolbar-bridge";
  document.body.append(host, bridge);
  const api = installWysiwygBridge({ dispatchEvent() {} });
  try {
    assert.equal(api.mount({ host_id: host.id, bridge_id: bridge.id, ast: remarkReferenceBackend.parse("前后"), markdown: "前后", document_revision: 1 }).ok, true);
    assert.equal(api.search(host.id, "后").total, 1);
    assert.equal(api.insertText(host.id, "中文").ok, true);
    assert.equal(api.search(host.id, "中文").total, 1);
    assert.equal(api.insertImage(host.id, "document.assets/pasted.png").ok, true);
    assert.equal(api.prepareModeSwitch(host.id).markdown, "前![粘贴的图片](document.assets/pasted.png)");
  } finally {
    api.destroy(host.id);
    host.remove();
    bridge.remove();
  }
});

test("paragraph alignment supports ranges, history and Markdown round trips", () => {
  for (const align of ["left", "center", "right", "justify"]) {
    let state = createEditorState("第一段\n\n## 第二段\n\n第三段");
    const end = state.doc.child(0).nodeSize + state.doc.child(1).nodeSize;
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 1, end - 1)));
    const dispatch = tr => { state = state.apply(tr); };
    assert.equal(toolbarCommands(wysiwygSchema)[`align_${align}`](state, dispatch), true);
    assert.equal(state.doc.child(0).attrs.textAlign, align);
    assert.equal(state.doc.child(1).attrs.textAlign, align);
    assert.equal(state.doc.child(2).attrs.textAlign, null);
    assert.deepEqual(parseMarkdown(serializeMarkdown(state.doc)).toJSON(), state.doc.toJSON());
    assert.equal(undo(state, dispatch), true);
    assert.equal(state.doc.child(0).attrs.textAlign, null);
    assert.equal(redo(state, dispatch), true);
    assert.equal(state.doc.child(0).attrs.textAlign, align);
  }
});

test("alignment handles a caret, empty paragraphs and nested list paragraphs", () => {
  for (const source of ["", "段落", "- 项目"]) {
    let state = createEditorState(source);
    toolbarCommands(wysiwygSchema).align_center(state, tr => { state = state.apply(tr); });
    assert.equal(state.selection.$from.parent.attrs.textAlign, "center");
    assert.deepEqual(parseMarkdown(serializeMarkdown(state.doc)).toJSON(), state.doc.toJSON());
  }
});

test("alignment metadata does not consume subsequent source position mappings", () => {
  const source = "第一段<!-- infinite-editor:align=center -->\n\n第二段";
  const doc = parseMarkdown(source);
  const mapper = new MarkdownPositionMapper(remarkReferenceBackend.parse(source), doc, source);
  assert.equal(mapper.sourceToProseMirror(source.indexOf("第二段")), doc.child(0).nodeSize + 1);
});
