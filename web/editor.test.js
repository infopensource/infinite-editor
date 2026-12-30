import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";

const dom = new JSDOM(
  '<!doctype html><div id="host"></div><textarea id="bridge"></textarea><textarea id="selection-status-bridge"></textarea>',
  { pretendToBeVisual: true }
);

globalThis.window = dom.window;
globalThis.Window = dom.window.Window;
globalThis.document = dom.window.document;
globalThis.navigator = dom.window.navigator;
globalThis.Event = dom.window.Event;
globalThis.CustomEvent = dom.window.CustomEvent;
globalThis.HTMLElement = dom.window.HTMLElement;
globalThis.Node = dom.window.Node;
globalThis.DOMRect = dom.window.DOMRect;
globalThis.MutationObserver = dom.window.MutationObserver;
globalThis.getComputedStyle = dom.window.getComputedStyle;
globalThis.requestAnimationFrame = dom.window.requestAnimationFrame.bind(dom.window);
globalThis.cancelAnimationFrame = dom.window.cancelAnimationFrame.bind(dom.window);
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

if (!dom.window.Range.prototype.getClientRects) {
  dom.window.Range.prototype.getClientRects = () => [];
}
if (!dom.window.Range.prototype.getBoundingClientRect) {
  dom.window.Range.prototype.getBoundingClientRect = () => ({
    bottom: 0, height: 0, left: 0, right: 0, top: 0, width: 0
  });
}

await import("./editor.js");
const api = window.InfiniteMarkdownEditor;

function resetDom() {
  api.destroy("host");
  document.body.innerHTML = '<div id="host"></div><textarea id="bridge"></textarea><textarea id="selection-status-bridge"></textarea>';
}

test.beforeEach(resetDom);
test.after(() => {
  api.destroy("host");
  dom.window.close();
});

test("mounts CodeMirror with the initial Markdown", () => {
  const result = api.mount("host", "bridge", "# 标题", 1);

  assert.equal(result.ok, true);
  assert.equal(api.getValue("host"), "# 标题");
  assert.ok(document.querySelector("#host .cm-editor"));
});

test("reports only the selected Markdown slice and resets after the selection collapses", async () => {
  api.mount("host", "bridge", "前 **选中** 后", 1);
  const bridge = document.getElementById("selection-status-bridge");

  api.setSelection("host", 2, 8);
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.deepEqual(JSON.parse(bridge.value), {
    selected: true,
    markdown: "**选中**",
  });

  api.setSelection("host", 8);
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.deepEqual(JSON.parse(bridge.value), { selected: false });
});

test("scroll synchronization works in both directions after preview publication and resizing", async () => {
  api.mount("host", "bridge", "one\ntwo\nthree", 1);
  document.body.insertAdjacentHTML("beforeend",
    '<section id="preview" class="preview-ready"><div id="markdown-math-preview" class="markdown-rendered-html"></div><div class="markdown-preview-staging" style="display:none"><p data-markdown-from="4">hidden</p></div></section>');
  const source = document.querySelector(".cm-scroller");
  const preview = document.getElementById("preview");
  let previewHeight = 2100;
  Object.defineProperties(source, {
    scrollHeight: { get: () => 1100 },
    clientHeight: { get: () => 100 },
  });
  Object.defineProperties(preview, {
    scrollHeight: { get: () => previewHeight },
    clientHeight: { get: () => 100 },
  });
  const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
  api.syncPreview("host", "preview");
  source.scrollTop = 500;
  source.dispatchEvent(new Event("scroll"));
  await frame();
  assert.equal(preview.scrollTop, 1000);
  preview.scrollTop = 500;
  preview.dispatchEvent(new Event("scroll"));
  await frame();
  assert.equal(source.scrollTop, 250);
  previewHeight = 4100;
  api.syncPreview("host", "preview");
  await frame();
  assert.equal(source.scrollTop, 125);
  source.scrollTop = 750;
  source.dispatchEvent(new Event("scroll"));
  await frame();
  assert.equal(preview.scrollTop, 3000);
});

test("sends user edits through the Dioxus bridge", () => {
  api.mount("host", "bridge", "hello", 1);
  let received = null;
  document.getElementById("bridge").addEventListener("input", (event) => {
    received = JSON.parse(event.target.value);
  });

  api.insertText("host", " world");

  assert.deepEqual(received, {
    document_revision: 1,
    edit_revision: 1,
    origin: "source",
    markdown: " worldhello",
    selection: { anchor: 6, head: 6 },
  });
  assert.equal(api.getValue("host"), " worldhello");
});

test("mode switches capture source scroll independently of the caret and reset for new documents", () => {
  api.mount("host", "bridge", "one\ntwo\nthree", 1);
  const source = document.querySelector(".cm-scroller");
  Object.defineProperties(source, {
    scrollHeight: { value: 2100 },
    clientHeight: { value: 100 },
  });
  source.scrollTop = 1300;
  assert.equal(api.prepareModeSwitch("host").ok, true);
  assert.ok(document.querySelector('#host .cm-content[contenteditable="true"]'), 'preparation must keep the source view alive');
  assert.equal(api.getSnapshot().scrollProgress, 0.65);
  assert.deepEqual(api.getSnapshot().selection, { anchor: 0, head: 0 });
  assert.equal(api.setScrollProgress(0, 0.2), false);
  assert.equal(api.getSnapshot().scrollProgress, 0.65);
  api.initialize("new document", 2, "bridge");
  assert.equal(api.getSnapshot().scrollProgress, null);
});

test("requests a system clipboard image through the Dioxus bridge", () => {
  document.body.insertAdjacentHTML(
    "beforeend",
    '<textarea id="clipboard-paste-bridge" data-native-clipboard="true"></textarea>',
  );
  let received = null;
  document.getElementById("clipboard-paste-bridge").addEventListener("input", (event) => {
    received = JSON.parse(event.target.value);
  });
  let completed = null;
  assert.equal(api.requestClipboardImage((path) => completed = path), true);
  assert.equal(typeof received.request_id, "number");
  assert.equal(
    api.completeClipboardImagePaste(received.request_id, "document.assets/pasted-image.png"),
    true,
  );
  assert.equal(completed, "document.assets/pasted-image.png");
});

test("pastes a native clipboard image into Markdown source", () => {
  document.body.insertAdjacentHTML(
    "beforeend",
    '<textarea id="clipboard-paste-bridge" data-native-clipboard="true"></textarea>',
  );
  api.mount("host", "bridge", "正文", 2);
  let request = null;
  document.getElementById("clipboard-paste-bridge").addEventListener("input", (event) => {
    request = JSON.parse(event.target.value);
  });
  const paste = new dom.window.Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(paste, "clipboardData", {
    value: { types: { length: 0 }, getData: () => "" },
  });

  assert.equal(document.querySelector("#host .cm-content").dispatchEvent(paste), false);
  assert.ok(request);
  api.completeClipboardImagePaste(request.request_id, "document.assets/pasted-image.png");
  assert.equal(api.getValue(), "![粘贴的图片](document.assets/pasted-image.png)正文");
});

test("ignores an asynchronous stale snapshot from the same document revision", () => {
  api.mount("host", "bridge", "old", 1);
  api.insertText("host", "new ");

  const result = api.setValue("host", "old", 1);

  assert.equal(result.ok, true);
  assert.equal(result.ignoredSnapshot, true);
  assert.equal(api.getValue("host"), "new old");
  assert.equal(api.undo("host"), true);
  assert.equal(api.getValue("host"), "old");
});

test("does not let another view steal the document bridge", () => {
  document.body.insertAdjacentHTML("beforeend", '<textarea id="other-bridge"></textarea>');
  api.mount("host", "bridge", "正文", 3);
  let primaryEvents = 0;
  let otherEvents = 0;
  document.getElementById("bridge").addEventListener("input", () => primaryEvents += 1);
  document.getElementById("other-bridge").addEventListener("input", () => otherEvents += 1);

  api.initialize("过期快照", 3, "other-bridge");
  api.applyChange(2, 2, "更新", "wysiwyg-input", "input.type", false);

  assert.equal(primaryEvents, 1);
  assert.equal(otherEvents, 0);
  assert.equal(api.getValue(), "正文更新");
});

test("switching document revisions clears the previous undo history", () => {
  api.mount("host", "bridge", "document A", 1);
  api.insertText("host", "edited ");
  assert.equal(api.undo("host"), true);
  api.insertText("host", "edited again ");

  const result = api.setValue("host", "document B", 2);

  assert.equal(result.ok, true);
  assert.equal(api.getValue("host"), "document B");
  assert.equal(api.undo("host"), false);
  assert.equal(api.getValue("host"), "document B");
});

test("keeps WYSIWYG Markdown changes in the shared undo and redo history", () => {
  api.initialize("原文", 7, "bridge");

  assert.equal(api.replaceAll("修改后的 Markdown", "wysiwyg").changed, true);
  assert.equal(api.getValue(), "修改后的 Markdown");
  assert.equal(api.undo(), true);
  assert.equal(api.getValue(), "原文");
  assert.equal(api.redo(), true);
  assert.equal(api.getValue(), "修改后的 Markdown");
});

test("applies font family and point size in source mode with undo support", () => {
  api.mount("host", "bridge", "前正文后", 1);
  api.setSelection("host", 1, 3);
  assert.equal(api.command("font_family:宋体").changed, true);
  assert.equal(api.getValue(), '前<span style="font-family:宋体">正文</span>后');
  assert.equal(api.command("font_size:18").changed, true);
  assert.ok(api.getValue().includes('font-size:18pt'));
  assert.equal(api.undo("host"), true);
  assert.equal(api.getValue(), '前<span style="font-family:宋体">正文</span>后');
});

test("applies bold and italic toolbar commands in Markdown source mode", () => {
  api.mount("host", "bridge", "Markdown source", 20);
  api.setSelection("host", 0, 8);

  assert.equal(api.command("bold").changed, true);
  assert.equal(api.getValue(), "**Markdown** source");
  assert.equal(api.command("italic").changed, true);
  assert.equal(api.getValue(), "***Markdown*** source");
});

test("toggles quote prefixes from the Markdown source toolbar", () => {
  api.mount("host", "bridge", "第一行\n第二行", 21);
  api.setSelection("host", 0, api.getValue().length);

  assert.equal(api.command("quote").changed, true);
  assert.equal(api.getValue(), "> 第一行\n> 第二行");
  assert.equal(api.command("quote").changed, true);
  assert.equal(api.getValue(), "第一行\n第二行");
});

test("source ribbon applies headings, tasks, code, and tables", () => {
  api.mount("host", "bridge", "段落", 30);
  assert.equal(api.command("heading6").changed, true);
  assert.equal(api.getValue(), "###### 段落");
  assert.equal(api.command("paragraph").changed, true);
  assert.equal(api.getValue(), "段落");
  assert.equal(api.command("task_list").changed, true);
  assert.equal(api.getValue(), "- [ ] 段落");
  assert.equal(api.command("task_list").changed, true);
  assert.equal(api.getValue(), "段落");
  api.setSelection("host", 0, 2);
  assert.equal(api.command("inline_code").changed, true);
  assert.equal(api.getValue(), "`段落`");
  assert.equal(api.command("table").changed, true);
  assert.match(api.getValue(), /\| 列 1 \| 列 2 \|/u);
});

test("source table insertion uses the requested dimensions and selects its first heading", () => {
  api.mount("host", "bridge", "段落", 32);
  assert.equal(api.command("table:4x3").changed, true);
  const lines = api.getValue().split("\n");
  assert.deepEqual(lines.slice(0, 5), [
    "| 列 1 | 列 2 | 列 3 |",
    "| --- | --- | --- |",
    "|  |  |  |",
    "|  |  |  |",
    "|  |  |  |",
  ]);
  assert.deepEqual(api.getSnapshot().selection, { anchor: 2, head: 5 });
  assert.equal(api.command("table:21x3").ok, false);
  assert.equal(api.getValue().split("\n").length, lines.length);
  assert.equal(api.undo(), true);
  assert.equal(api.getValue(), "段落");
});

test("source ribbon inserts links, images, and a screen-independent code fence", () => {
  api.mount("host", "bridge", "示例", 31);
  const originalPrompt = window.prompt;
  window.prompt = () => "https://example.com/a.png";
  try {
    api.setSelection("host", 0, 2);
    assert.equal(api.command("link").opened, true);
    const address = document.getElementById("infinite-link-href");
    address.value = "https://example.com/a.png";
    address.dispatchEvent(new Event("input", { bubbles: true }));
    document.querySelector(".infinite-link-dialog").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    assert.equal(api.getValue(), "[示例](https://example.com/a.png)");
    api.setSelection("host", api.getValue().length);
    assert.equal(api.command("image").changed, true);
    assert.match(api.getValue(), /!\[图片\]\(https:\/\/example\.com\/a\.png\)/u);
    assert.equal(api.command("code_block").changed, true);
    assert.match(api.getValue(), /```/u);
  } finally {
    window.prompt = originalPrompt;
  }
});

test("source links edit destinations and unlink without losing Markdown formatting or titles", () => {
  const initial = '前 [**示例**](https://example.com/a(b) "标题") 后';
  api.mount("host", "bridge", initial, 33);
  api.setSelection("host", initial.indexOf("示例") + 1);
  assert.equal(api.command("link").opened, true);
  assert.equal(document.getElementById("infinite-link-text").value, "**示例**");
  const address = document.getElementById("infinite-link-href");
  assert.equal(address.value, "https://example.com/a(b)");
  address.value = "https://new.example.com";
  address.dispatchEvent(new Event("input", { bubbles: true }));
  document.querySelector(".infinite-link-dialog").dispatchEvent(new Event("submit", { cancelable: true }));
  assert.equal(api.getValue(), '前 [**示例**](https://new.example.com "标题") 后');
  api.setSelection("host", 7);
  assert.equal(api.command("unlink").changed, true);
  assert.equal(api.getValue(), "前 **示例** 后");
  assert.equal(api.undo(), true);
  assert.equal(api.getValue(), '前 [**示例**](https://new.example.com "标题") 后');
  assert.equal(api.undo(), true);
  assert.equal(api.getValue(), initial);
});

test("source link cancellation and document switches never apply the captured selection", () => {
  api.mount("host", "bridge", "示例", 34);
  api.setSelection("host", 0, 2);
  api.command("link");
  document.querySelector(".infinite-link-button:not(.primary):not(.remove)").click();
  assert.equal(api.getValue(), "示例");
  assert.deepEqual(api.historyStatus(), { undo: false, redo: false });
  api.command("link");
  api.initialize("新文档", 35, "bridge");
  assert.equal(document.querySelector(".infinite-link-overlay"), null);
  assert.equal(api.getValue(), "新文档");
});

test("source unlink handles multiple reference links and leaves code and images intact", () => {
  const initial = '[**一**][ref] 和 [二](https://b.example)\n\n`[代码](https://c.example)` ![图片](a.png)\n\n[ref]: https://a.example';
  api.mount("host", "bridge", initial, 36);
  api.setSelection("host", 0, initial.indexOf("\n"));
  assert.equal(api.command("unlink").changed, true);
  assert.equal(api.getValue(), '**一** 和 二\n\n`[代码](https://c.example)` ![图片](a.png)\n\n[ref]: https://a.example');
  assert.equal(api.undo(), true);
  assert.equal(api.getValue(), initial);
});

test("closes bold markers independently inside each selected list item", () => {
  const first = "- 这是一个基于 Markdown 扩展 的富文本引擎原型。";
  const second = "- 这是一个基于 Markdown 扩展 的富文本引擎原型。这是";
  const markdown = `${first}\n${second}`;
  api.mount("host", "bridge", markdown, 22);
  api.setSelection("host", first.indexOf("Markdown"), first.length + 1 + second.indexOf(" 的富文本"));

  assert.equal(api.command("bold").changed, true);
  assert.equal(
    api.getValue(),
    "- 这是一个基于 **Markdown 扩展 的富文本引擎原型。**\n- **这是一个基于 Markdown 扩展** 的富文本引擎原型。这是",
  );

  assert.equal(api.command("bold").changed, true);
  assert.equal(api.getValue(), markdown);
});

test("does not include a trailing unselected line when toggling multiline bold", () => {
  const markdown = "第一行\n第二行\n第三行";
  api.mount("host", "bridge", markdown, 25);
  api.setSelection("host", 0, markdown.indexOf("第三行"));

  assert.equal(api.command("bold").changed, true);
  assert.equal(api.getValue(), "**第一行**\n**第二行**\n第三行");
  assert.equal(api.command("bold").changed, true);
  assert.equal(api.getValue(), markdown);
});

test("converts bullet markers to numbering instead of stacking markers", () => {
  api.mount("host", "bridge", "- 第一项\n- 第二项", 23);
  api.setSelection("host", 0, api.getValue().length);

  assert.equal(api.command("ordered_list").changed, true);
  assert.equal(api.getValue(), "1. 第一项\n2. 第二项");
});

test("numbering full lines does not consume the following blank line", () => {
  const markdown = "- 第一项\n- 第二项\n\n后文";
  api.mount("host", "bridge", markdown, 24);
  api.setSelection("host", 0, markdown.indexOf("\n\n") + 1);

  assert.equal(api.command("ordered_list").changed, true);
  assert.equal(api.getValue(), "1. 第一项\n2. 第二项\n\n后文");
});

test("groups a long WYSIWYG typing run into one undo step", () => {
  api.initialize("", 8, "bridge");
  for (let index = 0; index < 180; index += 1) {
    const position = api.getValue().length;
    const result = api.applyChange(
      position,
      position,
      "字",
      "wysiwyg-input",
      "input.type",
      false
    );
    assert.equal(result.changed, true);
  }

  assert.equal(api.undo(), true);
  assert.equal(api.getValue(), "");
});

test("supports immediate repeated undo and redo for isolated commands", () => {
  api.initialize("A", 9, "bridge");
  for (const value of ["B", "C", "D"]) {
    const result = api.applyChange(
      api.getValue().length,
      api.getValue().length,
      value,
      "wysiwyg-command",
      "input",
      true
    );
    assert.equal(result.changed, true);
  }

  assert.equal(api.undo(), true);
  assert.equal(api.undo(), true);
  assert.equal(api.undo(), true);
  assert.equal(api.getValue(), "A");
  assert.equal(api.redo(), true);
  assert.equal(api.redo(), true);
  assert.equal(api.redo(), true);
  assert.equal(api.getValue(), "ABCD");
});

test("undoes through the first edit after interleaved typing and Enter transactions", () => {
  api.initialize("", 10, "bridge");
  const apply = (insert, userEvent, isolate) => api.applyChange(
    api.getValue().length,
    api.getValue().length,
    insert,
    "wysiwyg-input",
    userEvent,
    isolate
  );

  apply("**a**", "input.type", false);
  apply("\n\n", "input", true);
  apply("**r**", "input.type", false);
  apply("\n\n", "input", true);
  apply("**k**", "input.type", false);

  let undoCount = 0;
  while (api.undo()) undoCount += 1;

  assert.equal(undoCount, 5);
  assert.equal(api.getValue(), "");
});

test("rejects a late initializer from an older document session", () => {
  api.initialize("new document", 12, "bridge");

  const result = api.initialize("old document", 11, "bridge", 0);

  assert.equal(result.staleDocument, true);
  assert.equal(api.getValue(), "new document");
  assert.equal(api.getSnapshot().documentRevision, 12);
});

test("returns a useful error when mount nodes are missing", () => {
  const result = api.mount("missing", "bridge", "", 1);

  assert.equal(result.ok, false);
  assert.match(result.error, /挂载节点/);
});

test("source syntax lifecycle retains shared edits and undo across detach/remount", () => {
  api.initialize("原文", 1);
  api.replaceAll("原文加粗", "wysiwyg-input", "input", true);
  assert.equal(api.mount("host", "bridge", "原文加粗", 1).ok, true);
  api.detach("host");
  api.replaceAll("原文加粗继续", "wysiwyg-input", "input", true);
  assert.equal(api.mount("host", "bridge", "原文加粗继续", 1).ok, true);
  assert.equal(api.undo(), true);
  assert.equal(api.getValue(), "原文加粗");
  assert.equal(api.undo(), true);
  assert.equal(api.getValue(), "原文");
  assert.equal(api.redo(), true);
  assert.equal(api.getValue(), "原文加粗");
});

test('plugin batches share one isolated undo event and reject stale or malformed ranges', () => {
  api.mount('host', 'bridge', 'alpha\n\nbeta', 1);
  api.insertText('host', 'manual ');
  const before = api.getSnapshot();
  const from = before.markdown.indexOf('alpha'), to = before.markdown.indexOf('beta');
  const result = api.applyPluginEdits(before, [{ from, to: from + 5, insert: 'ALPHA' }, { from: to, to: to + 4, insert: 'BETA' }]);
  assert.equal(result.changed, true);
  assert.equal(api.getValue(), 'manual ALPHA\n\nBETA');
  assert.equal(api.getSnapshot().origin, 'plugin');
  assert.equal(api.applyPluginEdits(before, [{ from: 0, to: 0, insert: 'stale' }]).ok, false);
  assert.equal(api.undo(), true); assert.equal(api.getValue(), before.markdown);
  assert.equal(api.undo(), true); assert.equal(api.getValue(), 'alpha\n\nbeta');
  assert.equal(api.redo(), true); assert.equal(api.getValue(), before.markdown);
  assert.equal(api.redo(), true); assert.equal(api.getValue(), 'manual ALPHA\n\nBETA');
  assert.equal(api.applyPluginEdits(api.getSnapshot(), [{ from: -1, to: 0, insert: 'bad' }]).ok, false);
});

test('hard_break returns a structured error instead of throwing when controller is absent', () => {
  api.destroy('host');
  const result = api.command('hard_break');
  assert.equal(result.ok, false);
  assert.equal(result.changed, false);
  assert.match(result.error, /未初始化/);
});
