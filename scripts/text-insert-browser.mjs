import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

export async function testTextInsert({ send, evaluate, until, output }) {
  const screenshot = async name => {
    const image = await send("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(output, name + ".png"), Buffer.from(image.data, "base64"));
  };
  await send("Emulation.setDeviceMetricsOverride", { width: 760, height: 640, deviceScaleFactor: 1, mobile: false });
  const dialog = ".insert-text-dialog";
  const md = "window.InfiniteMarkdownEditor.getValue()";
  const click = selector => evaluate(`document.querySelector('${selector}').click()`);
  const input = (selector, value, event = "input") => evaluate(`(() => {
    const el = document.querySelector('${dialog} ${selector}');
    el.value = ${JSON.stringify(value)};
    el.dispatchEvent(new Event('${event}', { bubbles: true }));
  })()`);
  const open = async label => {
    await click(`.ribbon-primary-command[aria-label="${label}"]`);
    await until(`!!document.querySelector('${dialog} .primary')`, label + " did not open");
  };
  const apply = async () => {
    await click(dialog + " .primary");
    await until(`!document.querySelector('${dialog}')`, "Insert failed");
  };
  await evaluate("document.querySelector('.ProseMirror').focus()");
  await send("Input.insertText", { text: "正文" });
  await until("document.querySelector('.ProseMirror').textContent.includes('正文')", "typing failed");
  await evaluate("[...document.querySelectorAll('.tabs-row button')].find(b=>b.textContent==='插入').click()");
  await until("!!document.querySelector('.ribbon-primary-command[aria-label=脚注]')", "Missing insert tab");
  assert.ok(await evaluate(`["脚注", "尾注", "代码块"].every(label => {
    const el = document.querySelector('.ribbon-primary-command[aria-label="' + label + '"]');
    return el?.innerText.includes(label) && el.getBoundingClientRect().right <= innerWidth;
  })`));
  assert.ok(await evaluate(`["作者", "摘要"].every(label => {
    const el = document.querySelector('.ribbon-group[aria-label="论文与引注"] button[aria-label="' + label + '"]');
    return el.getBoundingClientRect().bottom <= el.closest(".group-main").getBoundingClientRect().bottom + 1;
  })`), "Note buttons pushed other commands outside the ribbon");
  await screenshot("insert");
  await open("脚注");
  await until(`document.activeElement.matches("#note-input .note-editor")`, "Note input lacks focus");
  await click(dialog + " .primary");
  await until(`!!document.querySelector('${dialog} [role=alert]')`, "Empty note accepted");
  assert.ok(await evaluate(`document.querySelector("${dialog}").innerText.includes("插入脚注") && !document.querySelector("${dialog} select")`));
  await evaluate(`(() => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/html", "<p>Mill, <i>On Liberty</i>, ch 1.</p>");
    const editor = document.querySelector("#note-input .note-editor");
    editor.focus();
    editor.dispatchEvent(new ClipboardEvent("paste", {clipboardData, bubbles:true, cancelable:true}));
  })()`);
  await until(`document.querySelector('#note-input em')?.textContent === 'On Liberty'`, "Rich paste lost italics");
  await evaluate(`(() => {
    const text = document.querySelector('#note-input p').lastChild;
    document.getSelection().setBaseAndExtent(text,2,text,6);
  })()`);
  await click('#note-input [data-mark="strong"]');
  await until(`document.querySelector('#note-input strong')?.textContent === 'ch 1' && document.querySelector('.note-editor').textContent === 'Mill, On Liberty, ch 1.'`, "Selection was not formatted inline");
  await until(`!document.querySelector("${dialog} [role=alert]")`, "Stale empty note warning");
  await screenshot("note");
  await apply();
  await until(`${md} === '正文[^f1]\\n\\n[^f1]: Mill, *On Liberty*, **ch 1**.'`, "Footnote missing");
  await until(`document.querySelector('.footnote-content em')?.textContent === 'On Liberty' && document.querySelector('.footnote-content strong')?.textContent === 'ch 1'`, "Mixed styles were not rendered");
  await evaluate("window.InfiniteWysiwygEditor.command('infinite-prosemirror-host', 'undo')");
  await until(`${md} === '正文'`, "Undo should also remove the definition");
  await evaluate("window.InfiniteWysiwygEditor.command('infinite-prosemirror-host', 'redo')");
  await until(`${md}.includes('[^f1]:')`, "Redo failed");
  await open("脚注");
  await input("select", "f1", "change");
  await apply();
  await until(`${md}.startsWith('正文[^f1][^f1]') && ${md}.split('[^f1]:').length === 2`, "Reuse failed");
  await open("代码块");
  await until(`document.activeElement === document.querySelector('${dialog} textarea')`, "Code input lacks focus");
  await input("input", "rust");
  await input("textarea", "fn main() {\n    // ```\n}");
  await apply();
  await until(`${md}.includes('\`\`\`\`rust') && !!document.querySelector('#infinite-prosemirror-host .ProseMirror[contenteditable=true] pre[data-code-info=rust]')`, "Unsafe code fence");
  await open("代码块");
  assert.equal(await evaluate(`document.querySelector('${dialog} textarea').value`), "fn main() {\n    // ```\n}");
  await screenshot("code");
  await input("textarea", "let x = 1;");
  await apply();
  await until(`${md}.includes('let x = 1;') && document.querySelectorAll('#infinite-prosemirror-host .ProseMirror[contenteditable=true] pre').length === 1`, "Code edit failed");
  await evaluate("[...document.querySelectorAll('.status-view')].find(b=>b.textContent.startsWith('Markdown')).click()");
  await until("!!document.querySelector('.cm-editor') && !document.querySelector('.ProseMirror')", "Source view missing");
  await evaluate("window.InfiniteMarkdownEditor.setSelection('markdown-editor-host', 0, 2)");
  await open("尾注");
  const original = await evaluate(md);
  await until(`document.activeElement.matches("#note-input .note-editor")`, "Source note input lacks focus");
  assert.ok(await evaluate(`document.querySelector("${dialog}").innerText.includes("插入尾注") && !document.querySelector("${dialog} select")`));
  await send("Input.insertText", { text: "第二条" });
  await apply();
  await until(`${md}.startsWith("正文[^e2]") && ${md}.endsWith("[^e2]: 第二条")`, "Selection or numbering lost");
  await evaluate("window.InfiniteMarkdownEditor.undo()");
  await until(`${md} === ${JSON.stringify(original)}`, "Source undo did not remove both note edits");
  await evaluate("window.InfiniteMarkdownEditor.redo()");
  await until(`${md}.endsWith("[^e2]: 第二条")`, "Source redo failed");
  for (const [label, id] of [["脚注", "f1"], ["尾注", "e2"]]) {
    await open(label);
    assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll("${dialog} option"), o => o.value)`), ["", id]);
    await click(dialog + " .dialog-footer .dialog-btn:not(.primary)");
    await until(`!document.querySelector('${dialog}')`, "Cancel failed");
  }
  await evaluate(`window.InfiniteMarkdownEditor.setSelection('markdown-editor-host', ${md}.indexOf('let x'))`);
  await open("代码块");
  assert.equal(await evaluate(`document.querySelector('${dialog} input').value`), "rust");
  await input("input", "javascript");
  await apply();
  await until(`${md}.includes('\`\`\`javascript') && !${md}.includes('\`\`\`rust')`, "Source code language did not change");
  await evaluate("window.InfiniteMarkdownEditor.setSelection('markdown-editor-host', 0, 2)");
  await open("代码块");
  assert.equal(await evaluate(`document.querySelector('${dialog} textarea').value`), "正文");
  await apply();
  await until(`${md}.startsWith('\`\`\`\\n正文\\n\`\`\`')`, "Wrapping selection failed");
  await open("代码块");
  await click(dialog + " .unwrap-code");
  await until(`${md}.startsWith("正文") && !document.querySelector('${dialog}')`, "Code was not unwrapped");
  await evaluate("window.InfiniteMarkdownEditor.setSelection('markdown-editor-host', 0)");
  await open("代码块");
  await apply();
  await until("document.activeElement.matches('.cm-content')", "Source focus lost");
  await send("Input.insertText", { text: "hello" });
  await until(`${md}.startsWith('\`\`\`\\nhello\\n\`\`\`')`, "Typing after empty code insertion escaped the block");
  return { ok: true, output };
}
