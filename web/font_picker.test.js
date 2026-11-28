import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { installFontPicker } from "./font_picker.js";

function fixture() {
  const dom = new JSDOM('<div data-font-picker><input data-font-control="font_family" role="combobox" value="Carlito"><button data-font-toggle>▾</button></div><button id="outside">outside</button>', { pretendToBeVisual: true });
  const { window } = dom;
  const document = window.document;
  const api = installFontPicker(window);
  api.setCatalog({ entries: [
    { family: "Noto Sans CJK SC", source: "应用字体" },
    { family: "Noto Serif CJK SC", source: "应用字体" },
    { family: "Carlito", source: "应用字体" },
  ], directory: "/tmp/editor/fonts" });
  const input = document.querySelector("input");
  const press = element => element.dispatchEvent(new window.MouseEvent("pointerdown", { bubbles: true, cancelable: true }));
  const key = value => input.dispatchEvent(new window.KeyboardEvent("keydown", { key: value, bubbles: true, cancelable: true }));
  return { dom, window, document, input, press, key };
}

test("explicit font dropdown shows all available fonts and keeps the input editable", () => {
  const { dom, document, input, press } = fixture();
  press(document.querySelector("[data-font-toggle]"));
  assert.equal(input.getAttribute("aria-expanded"), "true");
  assert.equal(document.querySelectorAll('[role="option"]').length, 3);
  assert.ok(document.querySelector(".font-picker-note").textContent.includes("/tmp/editor/fonts"));
  input.value = "serif";
  input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  assert.equal(document.querySelectorAll('[role="option"]').length, 1);
  assert.equal(document.querySelector('[role="option"]').dataset.fontFamily, "Noto Serif CJK SC");
  dom.window.close();
});

test("picking an option commits one change without moving the document selection", () => {
  const { dom, document, input, press } = fixture();
  input.focus();
  let changes = 0;
  input.addEventListener("change", () => changes++);
  press(document.querySelector("[data-font-toggle]"));
  assert.equal(press(document.querySelector('[data-font-family="Noto Sans CJK SC"]')), false);
  document.querySelector('[data-font-family="Noto Sans CJK SC"]').click();
  assert.equal(input.value, "Noto Sans CJK SC");
  assert.equal(changes, 1);
  assert.equal(document.activeElement, input);
  assert.equal(document.querySelector('[role="listbox"]'), null);
  assert.equal(input.getAttribute("aria-expanded"), "false");
  dom.window.close();
});

test("keyboard navigation selects fonts and Escape cancels an unfinished edit", () => {
  const { dom, document, input, key } = fixture();
  key("ArrowDown");
  assert.ok(input.getAttribute("aria-activedescendant"));
  key("Enter");
  assert.equal(input.value, "Noto Sans CJK SC");
  key("ArrowDown");
  input.value = "unfinished";
  key("Escape");
  assert.equal(input.value, "Noto Sans CJK SC");
  assert.equal(document.querySelector('[role="listbox"]'), null);
  input.disabled = true;
  key("ArrowDown");
  assert.equal(document.querySelector('[role="listbox"]'), null);
  dom.window.close();
});

test("typing a font outside the catalog commits it, and remounting closes the popup", async () => {
  const { dom, document, input, key } = fixture();
  input.value = "My Installed Font";
  let value = null;
  input.addEventListener("change", () => value = input.value);
  input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  assert.equal(document.querySelectorAll('[role="option"]').length, 0);
  key("Enter");
  assert.equal(value, "My Installed Font");
  key("ArrowDown");
  input.closest("[data-font-picker]").remove();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(document.querySelector('[role="listbox"]'), null);
  dom.window.close();
});

test("browser system-font discovery runs only after its explicit action", async () => {
  const { dom, window, document, press } = fixture();
  let requests = 0;
  window.queryLocalFonts = async () => { requests++; return [{ family: "Local Font" }, { family: "Local Font" }]; };
  press(document.querySelector("[data-font-toggle]"));
  assert.equal(requests, 0);
  document.querySelector("[data-read-system-fonts]").click();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(requests, 1);
  assert.equal(document.querySelectorAll('[data-font-family="Local Font"]').length, 1);
  assert.equal(document.querySelector('[data-font-family="Local Font"] .font-picker-source').textContent, "系统字体");
  window.close();
});
