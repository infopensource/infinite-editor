import { normalizeFontFamily } from "./font_format.js";

export function installFontPicker(target = window) {
  if (target.InfiniteFontPicker) return target.InfiniteFontPicker;
  const document = target.document;
  let catalog = { entries: [], directory: null };
  let input = null, popup = null, matches = [], active = -1, original = "";
  let filter = "";

  function close() {
    input?.setAttribute("aria-expanded", "false");
    input?.removeAttribute("aria-activedescendant");
    popup?.remove();
    input = popup = null;
  }

  function highlight(index) {
    active = index;
    for (const [offset, option] of [...popup.querySelectorAll('[role="option"]')].entries()) {
      option.setAttribute("aria-selected", String(offset === active));
      if (offset === active) {
        input.setAttribute("aria-activedescendant", option.id);
        option.scrollIntoView?.({ block: "nearest" });
      }
    }
    if (active < 0) input.removeAttribute("aria-activedescendant");
  }

  function choose(family) {
    if (!input || !normalizeFontFamily(family)) return;
    const field = input;
    field.value = family;
    close();
    field.dispatchEvent(new target.Event("change", { bubbles: true }));
  }

  function note(text) {
    const element = document.createElement("div");
    element.className = "font-picker-note";
    element.textContent = text;
    popup.append(element);
  }

  function render(query = filter) {
    if (!popup || !input) return;
    filter = query;
    popup.replaceChildren();
    matches = catalog.entries.filter(entry => entry.family.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
    for (const [index, entry] of matches.entries()) {
      const option = document.createElement("div");
      option.id = `ribbon-font-option-${index}`;
      option.className = "font-picker-option";
      option.setAttribute("role", "option");
      option.dataset.fontFamily = entry.family;
      const name = document.createElement("span");
      name.textContent = entry.family;
      const source = document.createElement("span");
      source.className = "font-picker-source";
      source.textContent = entry.source;
      option.append(name, source);
      popup.append(option);
    }
    if (!matches.length) note("没有匹配字体，可直接输入已安装的字体名称后按 Enter。");
    if (catalog.directory) note(`应用字体目录：${catalog.directory}（添加后重启）`);
    if (catalog.error) note(catalog.error);
    if (typeof target.queryLocalFonts === "function") {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "font-picker-system";
      button.dataset.readSystemFonts = "true";
      button.textContent = "读取系统字体";
      popup.append(button);
    }
    highlight(matches.findIndex(entry => entry.family === input.value));
  }

  function open(field, query = "") {
    close();
    if (field.disabled) return;
    input = field;
    original = field.value;
    popup = document.createElement("div");
    popup.id = "ribbon-font-options";
    popup.className = "font-picker-popup";
    popup.setAttribute("role", "listbox");
    popup.setAttribute("aria-label", "可用字体");
    const bounds = field.getBoundingClientRect();
    popup.style.left = `${Math.max(4, Math.min(bounds.left, target.innerWidth - 310))}px`;
    popup.style.top = `${bounds.bottom + 3}px`;
    document.body.append(popup);
    field.setAttribute("aria-expanded", "true");
    field.focus({ preventScroll: true });
    render(query);
  }

  document.addEventListener("pointerdown", event => {
    const toggle = event.target.closest?.("[data-font-toggle]");
    if (toggle || popup?.contains(event.target)) event.preventDefault();
    if (toggle) {
      const field = toggle.closest("[data-font-picker]").querySelector("input");
      if (input === field) close(); else open(field);
    } else if (input && event.target !== input && !popup?.contains(event.target)) close();
  });
  document.addEventListener("click", async event => {
    const option = event.target.closest?.("[data-font-family]");
    if (option && popup?.contains(option)) { choose(option.dataset.fontFamily); return; }
    const toggle = event.target.closest?.("[data-font-toggle]");
    if (toggle && event.detail === 0) {
      const field = toggle.closest("[data-font-picker]").querySelector("input");
      if (input === field) close(); else open(field);
      return;
    }
    if (!event.target.closest?.("[data-read-system-fonts]")) return;
    try {
      const local = await target.queryLocalFonts();
      const known = new Set(catalog.entries.map(entry => entry.family));
      for (const font of local) {
        if (normalizeFontFamily(font.family) && !known.has(font.family)) {
          known.add(font.family);
          catalog.entries.push({ family: font.family, source: "系统字体" });
        }
      }
      if (popup) render();
    } catch {
      if (popup) note("未获得系统字体访问权限，仍可输入字体名称或选择应用字体。");
    }
  });
  document.addEventListener("input", event => {
    const field = event.target;
    if (!field.matches?.("[data-font-picker] input")) return;
    if (input !== field) open(field, field.value);
    else render(field.value);
  });
  document.addEventListener("keydown", event => {
    const field = event.target.matches?.("[data-font-picker] input") ? event.target
      : event.target.closest?.("[data-font-toggle]")?.closest("[data-font-picker]").querySelector("input");
    if (!field || field.disabled || event.isComposing) return;
    if (["ArrowDown", "ArrowUp"].includes(event.key)) {
      event.preventDefault();
      if (input !== field) open(field);
      if (matches.length) highlight((active + (event.key === "ArrowDown" ? 1 : -1) + matches.length) % matches.length);
    } else if (event.key === "Enter" || (event.key === " " && event.target !== field)) {
      event.preventDefault();
      if (event.target !== field) { if (input) close(); else open(field); }
      else if (input && active >= 0) choose(matches[active].family);
      else { field.dispatchEvent(new target.Event("change", { bubbles: true })); close(); }
    } else if (event.key === "Escape" && input) {
      event.preventDefault();
      input.value = original;
      close();
    } else if (event.key === "Tab") close();
  });
  document.addEventListener("focusout", event => {
    if (event.target === input && !popup?.contains(event.relatedTarget)) close();
  });
  target.addEventListener("resize", close);
  document.addEventListener("scroll", event => { if (popup && !popup.contains(event.target)) close(); }, true);
  const observer = new target.MutationObserver(() => { if (input && !input.isConnected) close(); });
  observer.observe(document.body, { childList: true, subtree: true });

  target.InfiniteFontPicker = Object.freeze({
    setCatalog(value) {
      const seen = new Set();
      catalog = { ...value, entries: (value.entries ?? []).filter(entry => {
        if (!normalizeFontFamily(entry.family) || seen.has(entry.family)) return false;
        seen.add(entry.family); return true;
      }) };
      if (popup) render();
    },
  });
  if (target.__infiniteFontCatalog) target.InfiniteFontPicker.setCatalog(target.__infiniteFontCatalog);
  return target.InfiniteFontPicker;
}
