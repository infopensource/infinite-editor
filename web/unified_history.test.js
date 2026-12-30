import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { joinBackward } from "prosemirror-commands";
import { TextSelection } from "prosemirror-state";
import { listCommands } from "./wysiwyg/commands/lists.js";
import { paginationKey, setPaginationBoundaries } from "./wysiwyg/plugins/pagination.js";

const dom = new JSDOM(
  '<!doctype html><main class="editor-surface"><div id="wysiwyg"></div></main><textarea id="bridge"></textarea>',
  { pretendToBeVisual: true },
);

globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.navigator = dom.window.navigator;
globalThis.Node = dom.window.Node;
globalThis.NodeFilter = dom.window.NodeFilter;
globalThis.HTMLElement = dom.window.HTMLElement;
globalThis.MutationObserver = dom.window.MutationObserver;
globalThis.DOMParser = dom.window.DOMParser;
globalThis.Event = dom.window.Event;
globalThis.CustomEvent = dom.window.CustomEvent;
globalThis.getComputedStyle = dom.window.getComputedStyle;
globalThis.requestAnimationFrame = dom.window.requestAnimationFrame.bind(dom.window);
globalThis.cancelAnimationFrame = dom.window.cancelAnimationFrame.bind(dom.window);
globalThis.ResizeObserver = class {
  observe() {}
  disconnect() {}
};

if (!dom.window.Range.prototype.getClientRects) {
  dom.window.Range.prototype.getClientRects = () => [];
}
if (!dom.window.Range.prototype.getBoundingClientRect) {
  dom.window.Range.prototype.getBoundingClientRect = () => new dom.window.DOMRect();
}

await import("./editor.js");
const { WysiwygBridgeSession } = await import("./wysiwyg/bridge/session.js");
const { remarkReferenceBackend } = await import("./wysiwyg/markdown/backend.js");
const documentSession = window.InfiniteMarkdownEditor;

function applyRustProjection(session) {
  const snapshot = documentSession.getSnapshot();
  return session.setDocument({
    ast: remarkReferenceBackend.parse(snapshot.markdown),
    markdown: snapshot.markdown,
    documentRevision: snapshot.documentRevision,
    editRevision: snapshot.editRevision,
    selection: snapshot.selection,
  });
}

test.after(() => {
  documentSession.destroy("source");
  dom.window.close();
});

test("source and WYSIWYG edits share one chronological undo and redo history", () => {
  const bridge = document.getElementById("bridge");
  let wysiwyg = new WysiwygBridgeSession({
    host: document.getElementById("wysiwyg"),
    bridge,
    ast: remarkReferenceBackend.parse("原文"),
    markdown: "原文",
    documentRevision: 1,
    documentSession,
    changeDebounceMs: 1000,
  });

  wysiwyg.editor.view.dispatch(wysiwyg.editor.state.tr.setSelection(
    TextSelection.create(wysiwyg.editor.state.doc, 3),
  ));
  wysiwyg.editor.view.dispatch(wysiwyg.editor.state.tr.insertText("一"));
  wysiwyg.flushChange("wysiwyg-input");
  assert.equal(documentSession.getValue(), "原文一");

  const scroller = document.querySelector(".editor-surface");
  scroller.scrollTop = 240;
  assert.equal(wysiwyg.command("undo").changed, true);
  assert.equal(applyRustProjection(wysiwyg).preservedHistory, true);
  assert.equal(wysiwyg.editor.getMarkdown(), "原文");
  assert.equal(wysiwyg.editor.state.selection.head, 3);
  assert.equal(wysiwyg.editor.view.hasFocus(), true);

  assert.equal(wysiwyg.command("redo").changed, true);
  assert.equal(applyRustProjection(wysiwyg).preservedHistory, true);
  assert.equal(wysiwyg.editor.getMarkdown(), "原文一");

  wysiwyg.destroy();
  document.body.innerHTML = '<div id="source"></div><textarea id="bridge"></textarea>';
  assert.equal(documentSession.mount("source", "bridge", "原文一", 1).ok, true);
  documentSession.insertText("source", "源码");
  assert.equal(documentSession.getValue(), "原文一源码");
  documentSession.detach("source");

  document.body.innerHTML = '<main class="editor-surface"><div id="wysiwyg"></div></main><textarea id="bridge"></textarea>';
  const current = documentSession.getSnapshot();
  wysiwyg = new WysiwygBridgeSession({
    host: document.getElementById("wysiwyg"),
    bridge: document.getElementById("bridge"),
    ast: remarkReferenceBackend.parse(current.markdown),
    markdown: current.markdown,
    documentRevision: current.documentRevision,
    editRevision: current.editRevision,
    documentSession,
  });

  assert.equal(wysiwyg.command("undo").changed, true);
  applyRustProjection(wysiwyg);
  assert.equal(wysiwyg.editor.getMarkdown(), "原文一");
  assert.equal(wysiwyg.command("undo").changed, true);
  applyRustProjection(wysiwyg);
  assert.equal(wysiwyg.editor.getMarkdown(), "原文");
  wysiwyg.destroy();
});

test("attaching a source view does not reset the persistent history", () => {
  document.body.innerHTML = '<div id="source"></div><textarea id="bridge"></textarea>';
  documentSession.initialize("A", 2, "bridge", 0);
  documentSession.replaceAll("AB", "wysiwyg-input", "input.type", false, {
    anchor: 2,
    head: 2,
  });

  documentSession.mount("source", "bridge", "AB", 2);
  assert.equal(documentSession.undo(), true);
  assert.equal(documentSession.getValue(), "A");
  documentSession.detach("source");
});

test("grouped edits restore matching rich selections through rapid history and reject old echoes", () => {
  document.body.innerHTML = '<main class="editor-surface"><div id="wysiwyg"></div></main><textarea id="bridge"></textarea>';
  const session = new WysiwygBridgeSession({
    host: document.getElementById("wysiwyg"),
    bridge: document.getElementById("bridge"),
    ast: remarkReferenceBackend.parse("abcd"),
    markdown: "abcd",
    documentRevision: 3,
    documentSession,
  });
  session.editor.view.dispatch(session.editor.state.tr.setSelection(
    TextSelection.create(session.editor.state.doc, 2, 4),
  ));
  session.editor.view.dispatch(session.editor.state.tr.insertText("X"));
  session.flushChange();
  session.editor.view.dispatch(session.editor.state.tr.insertText("Y"));
  session.flushChange();
  const finalSelection = session.editor.state.selection.toJSON();
  const finalText = session.editor.getMarkdown();
  session.command("undo");
  assert.equal(session.editor.getMarkdown(), documentSession.getValue());
  assert.equal(session.editor.getMarkdown(), "abcd");
  assert.deepEqual(session.editor.state.selection.toJSON(), { type: "text", anchor: 2, head: 4 });
  const old = documentSession.getSnapshot();
  session.command("redo");
  assert.equal(session.editor.getMarkdown(), finalText);
  assert.deepEqual(session.editor.state.selection.toJSON(), finalSelection);
  assert.equal(session.setDocument({ ...old, ast: remarkReferenceBackend.parse(old.markdown) }).stale, true);
  assert.equal(session.editor.getMarkdown(), finalText);
  session.destroy();
});

test("rapid list indentation and pending typing create separate shared undo entries", () => {
  document.body.innerHTML = '<div id="wysiwyg"></div><textarea id="bridge"></textarea>';
  const session = new WysiwygBridgeSession({
    host: document.getElementById("wysiwyg"), bridge: document.getElementById("bridge"),
    ast: remarkReferenceBackend.parse("- A\n- B"), markdown: "- A\n- B",
    documentRevision: 4, documentSession, changeDebounceMs: 1000,
  });
  const editor = session.editor;
  let pos;
  editor.state.doc.descendants((node, position) => { if (node.isText && node.text === "B") pos = position; });
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, pos + 1)));
  editor.view.dispatch(editor.state.tr.insertText(" typed"));
  const typed = editor.getMarkdown();
  const commands = listCommands(editor.state.schema);
  commands.indent(editor.state, tr => editor.view.dispatch(tr));
  const nested = editor.getMarkdown();
  commands.indent(editor.state, tr => editor.view.dispatch(tr));
  const visuallyIndented = editor.getMarkdown();
  assert.equal(documentSession.getValue(), visuallyIndented);
  assert.equal(session.command("undo").changed, true);
  assert.equal(editor.getMarkdown(), nested);
  assert.equal(session.command("undo").changed, true);
  assert.equal(editor.getMarkdown(), typed);
  assert.equal(session.command("undo").changed, true);
  assert.equal(editor.getMarkdown(), "* A\n* B");
  for (const expected of [typed, nested, visuallyIndented]) {
    assert.equal(session.command("redo").changed, true);
    assert.equal(editor.getMarkdown(), expected);
    assert.equal(editor.state.selection.$from.parent.textContent, "B typed");
  }
  session.destroy();
});

test("each empty-body level exit is one shared undo step and restores the blank caret", () => {
  for (const [method, revision] of [["enter", 5], ["backspace", 6]]) {
    document.body.innerHTML = '<div id="wysiwyg"></div><textarea id="bridge"></textarea>';
    const source = "1. Parent\n   - A\n     - Leaf\n\n       &nbsp;\n   - B\n     - Child\n       - Grandchild";
    const session = new WysiwygBridgeSession({
      host: document.getElementById("wysiwyg"), bridge: document.getElementById("bridge"),
      ast: remarkReferenceBackend.parse(source), markdown: source,
      documentRevision: revision, documentSession, changeDebounceMs: 1000,
    });
    const editor = session.editor;
    const following = () => {
      const result = [];
      editor.state.doc.descendants((node, pos) => {
        if (node.type.name !== "list_item" || !["B", "Child", "Grandchild"].includes(node.firstChild.textContent)) return;
        const $pos = editor.state.doc.resolve(pos + 1);
        let depth = 0;
        for (let d = $pos.depth; d > 0; d--) if ($pos.node(d).type.name.endsWith("_list")) depth++;
        result.push({ text: node.firstChild.textContent, depth, attrs: node.attrs, type: $pos.node(-1).type.name });
      });
      return result;
    };
    const originalFollowing = following();
    let blank;
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name === "paragraph" && node.content.size === 0) blank = pos + 1;
    });
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, blank)));
    const snapshots = [{ doc: editor.state.doc, selection: editor.state.selection.toJSON() }];
    for (let index = 0; index < 3; index++) {
      assert.equal(listCommands(editor.state.schema)[method](editor.state, tr => editor.view.dispatch(tr)), true);
      assert.equal(editor.state.selection.$from.parent.content.size, 0);
      assert.equal(documentSession.getValue(), editor.getMarkdown());
      assert.deepEqual(following(), originalFollowing);
      snapshots.push({ doc: editor.state.doc, selection: editor.state.selection.toJSON() });
    }
    for (let index = 2; index >= 0; index--) {
      assert.equal(session.command("undo").changed, true);
      applyRustProjection(session);
      assert.deepEqual(following(), originalFollowing);
      assert.ok(editor.state.doc.eq(snapshots[index].doc));
      assert.deepEqual(editor.state.selection.toJSON(), snapshots[index].selection);
    }
    for (let index = 1; index <= 3; index++) {
      assert.equal(session.command("redo").changed, true);
      assert.deepEqual(following(), originalFollowing);
      assert.ok(editor.state.doc.eq(snapshots[index].doc));
      assert.deepEqual(editor.state.selection.toJSON(), snapshots[index].selection);
    }
    session.destroy();
  }
});

test("header and footer styles undo independently between body edits and survive remount", () => {
  document.body.innerHTML = '<main data-page-furniture="" class="editor-surface"><div id="wysiwyg"></div></main><textarea id="bridge"></textarea>';
  const session = new WysiwygBridgeSession({
    host: document.getElementById('wysiwyg'), bridge: document.getElementById('bridge'),
    ast: remarkReferenceBackend.parse('Body'), markdown: 'Body', documentRevision: 10, documentSession,
  });
  const original = documentSession.getPageFurniture();
  const settings = structuredClone(original);
  settings.header.enabled = true;
  settings.header.left = [{ kind: 'text', value: 'Header' }];
  settings.header.style.color = '#ff0000';
  settings.footer.enabled = true;
  settings.footer.center = [{ kind: 'page' }, { kind: 'text', value: '/' }, { kind: 'pages' }];
  settings.footer.style.font_size_pt = 12;
  assert.equal(documentSession.setPageFurniture(settings).changed, true);
  const liveState = session.editor.state;
  assert.equal(session.command('undo').changed, true);
  assert.equal(session.editor.state, liveState, 'Metadata undo must not replace the editor state');
  assert.deepEqual(documentSession.getPageFurniture(), original);
  session.command('redo');
  assert.deepEqual(documentSession.getPageFurniture(), settings);
  session.editor.view.dispatch(session.editor.state.tr.insertText('Edited'));
  session.flushChange();
  session.command('undo');
  assert.equal(session.editor.getMarkdown(), 'Body');
  assert.deepEqual(documentSession.getPageFurniture(), settings);
  session.command('undo');
  assert.deepEqual(documentSession.getPageFurniture(), original);
  session.command('redo');
  assert.deepEqual(documentSession.getPageFurniture(), settings);
  const message = JSON.parse(document.getElementById('bridge').value);
  assert.deepEqual(message.page_furniture, settings);
  session.destroy();
  documentSession.initialize('Body', 10, 'bridge');
  assert.deepEqual(documentSession.getPageFurniture(), settings);
  const returned = documentSession.getPageFurniture();
  returned.header.style.font_size_pt = 36;
  assert.equal(documentSession.getPageFurniture().header.style.font_size_pt, 9);
});

test("an immediate source switch mounts the latest text even when the Rust snapshot is delayed", () => {
  document.body.innerHTML = '<div id="source"></div><textarea id="bridge"></textarea>';
  documentSession.mount('source', 'bridge', '旧内容', 11);
  documentSession.setSelection('source', 0, 3);
  documentSession.insertText('source', '源码中刚修改的内容');
  const prepared = documentSession.prepareModeSwitch('source');
  assert.equal(prepared.ok, true);
  assert.equal(prepared.markdown, '源码中刚修改的内容');
  assert.equal(prepared.edit_revision, documentSession.getRevision());

  document.body.innerHTML = '<main class="editor-surface"><div id="wysiwyg"></div></main><textarea id="bridge"></textarea>';
  const session = new WysiwygBridgeSession({
    host: document.getElementById('wysiwyg'), bridge: document.getElementById('bridge'),
    ast: remarkReferenceBackend.parse('旧内容'), markdown: '旧内容',
    documentRevision: 11, editRevision: 0, documentSession,
  });
  assert.equal(session.editor.state.doc.textContent, '源码中刚修改的内容');
  session.editor.view.dispatch(session.editor.state.tr.insertText('继续编辑'));
  session.prepareModeSwitch();
  const latest = documentSession.getValue();
  assert.ok(latest.includes('源码中刚修改的内容'));
  assert.ok(latest.includes('继续编辑'));
  session.destroy();
  document.body.innerHTML = '<div id="source"></div><textarea id="bridge"></textarea>';
  documentSession.mount('source', 'bridge', '旧内容', 11);
  assert.equal(documentSession.getValue(), latest);
  assert.equal(document.querySelector('.cm-content').textContent, latest);
  documentSession.detach('source');
});

test("switching without rich edits preserves the exact source spelling in the switch snapshot", () => {
  const markdown = '- 源码中的列表\n\n原始段落';
  document.body.innerHTML = '<main class="editor-surface"><div id="wysiwyg"></div></main><textarea id="bridge"></textarea>';
  const session = new WysiwygBridgeSession({
    host: document.getElementById('wysiwyg'), bridge: document.getElementById('bridge'),
    ast: remarkReferenceBackend.parse(markdown), markdown,
    documentRevision: 12, documentSession,
  });
  const prepared = session.prepareModeSwitch();
  assert.equal(prepared.markdown, markdown);
  assert.equal(prepared.markdown, documentSession.getValue());
  session.destroy();
});

test('a delayed AST projection from a previous view cannot update a remounted rich editor', () => {
  document.body.innerHTML = '<main class="editor-surface"><div id="wysiwyg"></div></main><textarea id="bridge"></textarea>';
  const config = { host: document.getElementById('wysiwyg'), bridge: document.getElementById('bridge'),
    ast: remarkReferenceBackend.parse('当前正文'), markdown: '当前正文', documentRevision: 13, documentSession };
  const old = new WysiwygBridgeSession(config);
  const oldEpoch = old.scope.epoch;
  old.destroy();
  const current = new WysiwygBridgeSession(config);
  const result = current.setDocument({ ast: remarkReferenceBackend.parse('过期正文'), markdown: '过期正文',
    documentRevision: 13, editRevision: 100, viewEpoch: oldEpoch });
  assert.equal(result.stale, true);
  assert.equal(current.editor.state.doc.textContent, '当前正文');
  current.destroy();
});

test('final rich input made after switch preparation survives a detached DOM and late destruction', () => {
  document.body.innerHTML = '<main class="editor-surface"><div id="wysiwyg"></div></main><textarea id="bridge"></textarea>';
  const session = new WysiwygBridgeSession({ host: document.getElementById('wysiwyg'),
    bridge: document.getElementById('bridge'), markdown: '原文', ast: remarkReferenceBackend.parse('原文'),
    documentRevision: 14, documentSession, changeDebounceMs: 1000 });
  const snapshot = session.prepareModeSwitch();
  session.editor.view.dispatch(session.editor.state.tr.insertText('准备之后的输入'));
  document.body.innerHTML = '<div id="source"></div><textarea id="bridge"></textarea>';
  assert.equal(documentSession.mount('source', 'bridge', snapshot.markdown, 14).ok, true);
  assert.ok(documentSession.getValue().includes('准备之后的输入'));
  assert.ok(document.querySelector('.cm-content').textContent.includes('准备之后的输入'));
  session.destroy();
  assert.equal(documentSession.getScheduler().scope.mode, 'source');
  documentSession.detach('source');
});

test('a shared rich commit cannot overwrite rich selection status with a delayed source projection', async () => {
  document.body.innerHTML = '<main class="editor-surface"><div id="wysiwyg"></div></main><textarea id="bridge"></textarea><textarea id="selection-status-bridge"></textarea>';
  const session = new WysiwygBridgeSession({ host: document.getElementById('wysiwyg'),
    bridge: document.getElementById('bridge'), markdown: '原文', ast: remarkReferenceBackend.parse('原文'),
    onSelectionChange: status => { document.getElementById('selection-status-bridge').value = JSON.stringify(status); },
    documentRevision: 15, documentSession });
  try {
    session.editor.view.dispatch(session.editor.state.tr.insertText('新'));
    session.editor.view.dispatch(session.editor.state.tr.setSelection(TextSelection.create(session.editor.state.doc, 1, 3)));
    session.flushChange();
    await new Promise(resolve => setTimeout(resolve, 180));
    const status = JSON.parse(document.getElementById('selection-status-bridge').value);
    assert.equal(status.selected, true);
    assert.equal(typeof status.text, 'string');
    assert.equal(status.markdown, undefined);
  } finally { session.destroy(); }
});

test('rich pending input is flushed before plugin edits, and AI undo/redo restores the rich document', () => {
  document.body.innerHTML = '<main class="editor-surface"><div id="wysiwyg"></div></main><textarea id="bridge"></textarea>';
  const session = new WysiwygBridgeSession({ host: document.getElementById('wysiwyg'),
    bridge: document.getElementById('bridge'), markdown: 'alpha\n\nbeta', ast: remarkReferenceBackend.parse('alpha\n\nbeta'),
    documentRevision: 16, documentSession, changeDebounceMs: 1000 });
  try {
    const old = documentSession.getSnapshot();
    session.editor.view.dispatch(session.editor.state.tr.insertText('manual '));
    assert.equal(documentSession.applyPluginEdits(old, [{ from: 0, to: 5, insert: 'stale' }]).ok, false);
    const before = documentSession.getSnapshot();
    const from = before.markdown.indexOf('alpha'), end = before.markdown.indexOf('beta');
    assert.equal(documentSession.applyPluginEdits(before, [{ from, to: from + 5, insert: 'ALPHA' }, { from: end, to: end + 4, insert: 'BETA' }]).ok, true);
    applyRustProjection(session);
    assert.equal(session.editor.state.doc.textContent, 'manual ALPHABETA');
    assert.equal(session.command('undo').changed, true); applyRustProjection(session);
    assert.equal(documentSession.getValue(), before.markdown);
    assert.equal(session.editor.state.doc.textContent, 'manual alphabeta');
    assert.equal(session.command('redo').changed, true); applyRustProjection(session);
    assert.equal(session.editor.state.doc.textContent, 'manual ALPHABETA');
  } finally { session.destroy(); }
});

test('typing immediately after an AI commit cannot restore the old rich document', () => {
  document.body.innerHTML = '<main class="editor-surface"><div id="wysiwyg"></div></main><textarea id="bridge"></textarea>';
  const session = new WysiwygBridgeSession({ host: document.getElementById('wysiwyg'),
    bridge: document.getElementById('bridge'), markdown: 'original', ast: remarkReferenceBackend.parse('original'),
    documentRevision: 17, documentSession, changeDebounceMs: 1000 });
  try {
    const expected = documentSession.getSnapshot();
    assert.equal(documentSession.applyPluginEdits(expected, [{ from: 0, to: 8, insert: 'AI revised' }]).ok, true);
    // No Rust acknowledgement has run between the AI transaction and typing.
    assert.equal(session.editor.state.doc.textContent, 'AI revised');
    session.editor.view.dispatch(session.editor.state.tr.insertText('typed '));
    session.flushChange();
    assert.equal(documentSession.getValue(), 'typed AI revised');
    session.command('undo');
    assert.equal(documentSession.getValue(), 'AI revised');
    session.command('undo');
    assert.equal(documentSession.getValue(), 'original');
  } finally { session.destroy(); }
});

test('joining the last extra table paragraph commits pipe Markdown in the same rich edit', () => {
  document.body.innerHTML = '<main class="editor-surface"><div id="wysiwyg"></div></main><textarea id="bridge"></textarea>';
  const original = '<table><tr><th>Header</th></tr><tr><td><p>First </p><p>second[^1]</p></td></tr></table>\n\n[^1]: Endnote.';
  const expected = '| Header |\n| --- |\n| First second[^1] |\n\n[^1]: Endnote.';
  const session = new WysiwygBridgeSession({
    host: document.getElementById('wysiwyg'), bridge: document.getElementById('bridge'),
    markdown: original, ast: remarkReferenceBackend.parse(original),
    documentRevision: 18, documentSession, changeDebounceMs: 1000,
  });
  try {
    const { view } = session.editor;
    let caret;
    view.state.doc.descendants((node, pos) => {
      if (node.type.name === 'paragraph' && node.textContent === 'second') caret = pos + 1;
    });
    assert.ok(caret);
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, caret)));
    assert.equal(joinBackward(view.state, view.dispatch), true);
    assert.equal(documentSession.getValue(), expected);
    assert.equal(session.command('undo').changed, true);
    assert.equal(documentSession.getValue(), original);
    assert.equal(session.command('redo').changed, true);
    assert.equal(documentSession.getValue(), expected);
  } finally { session.destroy(); }
});

test("undo preserves the viewport through pagination and centers only an offscreen caret", async () => {
  const host = document.getElementById("wysiwyg");
  const container = host.closest(".editor-surface");
  const session = new WysiwygBridgeSession({
    host, bridge: document.getElementById("bridge"), markdown: "正文",
    ast: remarkReferenceBackend.parse("正文"), documentRevision: 9999, documentSession,
  });
  const settle = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  try {
    container.getBoundingClientRect = () => new dom.window.DOMRect(0, 100, 600, 500);
    session.editor.view.coordsAtPos = () => ({ top: 250, bottom: 270 });
    session.editor.view.dispatch(session.editor.state.tr.insertText("新"));
    session.flushChange();
    const restore = session.editor.restoreSnapshot.bind(session.editor);
    session.editor.restoreSnapshot = snapshot => { restore(snapshot); container.scrollTop = 0; };
    container.scrollTop = 720;
    assert.equal(session.command("undo").changed, true);
    assert.equal(container.scrollTop, 720);
    await settle();
    assert.equal(container.scrollTop, 720);
    session.editor.view.coordsAtPos = () => ({ top: 750, bottom: 770 });
    assert.equal(session.command("redo").changed, true);
    await settle();
    assert.equal(container.scrollTop, 1130);
    session.command("undo");
    container.scrollTop = 320;
    await settle();
    assert.equal(container.scrollTop, 320);
  } finally {
    delete container.getBoundingClientRect;
    session.destroy();
  }
});

test("same-document setDocument without richSnapshot.doc preserves pagination and restores stored selection", async () => {
  document.body.innerHTML = '<main class="editor-surface"><div id="wysiwyg"></div></main><textarea id="bridge"></textarea>';
  const initial = "第一段文字。\n\n第二段文字。";
  const session = new WysiwygBridgeSession({
    host: document.getElementById("wysiwyg"), bridge: document.getElementById("bridge"),
    markdown: initial, ast: remarkReferenceBackend.parse(initial),
    documentRevision: 10000, documentSession, changeDebounceMs: 1000,
  });
  const container = document.querySelector(".editor-surface");
  const settle = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  try {
    const secondStart = session.editor.state.doc.firstChild.nodeSize;
    assert.equal(setPaginationBoundaries(session.editor.view, [{ position: secondStart, height: 180, kind: "automatic" }], []), true);
    const stateBefore = paginationKey.getState(session.editor.state);
    assert.equal(stateBefore.positions.length, 1);

    const updated = "第一段文字改。\n\n第二段文字。";
    const storedSelection = { type: "text", anchor: 4, head: 6 };
    container.scrollTop = 320;
    const result = session.setDocument({
      ast: remarkReferenceBackend.parse(updated),
      markdown: updated,
      documentRevision: 10000,
      editRevision: 1,
      selection: { anchor: 0, head: 0 },
      richSnapshot: { selection: storedSelection },
    });
    assert.equal(result.ok, true);
    assert.equal(result.applied, true);
    assert.equal(session.editor.getMarkdown(), updated);
    assert.deepEqual(session.editor.state.selection.toJSON(), storedSelection);
    const stateAfter = paginationKey.getState(session.editor.state);
    assert.equal(stateAfter.positions.length, 1);
    assert.equal(stateAfter.decorations.find(0, session.editor.state.doc.content.size, spec => spec.kind === "page-gap").length, 1);
    assert.equal(container.scrollTop, 320);
    await settle();
    assert.equal(container.scrollTop, 320);
  } finally {
    session.destroy();
  }
});
