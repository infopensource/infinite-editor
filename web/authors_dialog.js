import { authorEntryLimit, validateAuthors } from "./wysiwyg/markdown/authors.js";

export function openAuthorsDialog({ ownerDocument = document, data, onSave, onClose }) {
  const doc = ownerDocument;
  doc.querySelector(".paper-authors-dialog")?.close();
  const create = (tag, className, text) => {
    const el = doc.createElement(tag);
    if (className) el.className = className;
    if (text) el.textContent = text;
    return el;
  };
  const button = (label, handler) => {
    const element = create("button", "infinite-link-button", label);
    element.type = "button";
    element.addEventListener("click", handler);
    return element;
  };

  const dialog = create("dialog", "paper-authors-dialog");
  dialog.setAttribute("aria-labelledby", "paper-authors-dialog-title");
  const form = create("form");
  form.noValidate = true;
  const header = create("header", "infinite-link-header");
  const title = create("h2", "", data ? "编辑作者与单位" : "添加作者与单位");
  title.id = "paper-authors-dialog-title";
  header.append(title, button("关闭", () => dialog.close()));
  const body = create("div", "paper-authors-form-body");
  const error = create("p", "infinite-link-error");
  error.setAttribute("role", "alert");

  function rows(label, fields, initial, orderable) {
    const group = create("fieldset", "paper-authors-fields");
    group.appendChild(create("legend", "", label));
    const list = create("div", "paper-authors-rows");
    function addRow(values = {}, focus = true) {
      if (list.children.length >= authorEntryLimit) return;
      const row = create("div", "paper-authors-row");
      for (const [key, title, placeholder] of fields) {
        const field = create("label", "paper-authors-field", title);
        const input = create("input", "infinite-link-input");
        input.type = key === "email" ? "email" : "text";
        input.name = key;
        input.value = values[key] ?? "";
        input.placeholder = placeholder;
        input.maxLength = 1024;
        field.appendChild(input);
        row.appendChild(field);
      }
      const actions = create("div", "paper-authors-row-actions");
      if (orderable) {
        actions.append(
          button("上移", () => {
            if (row.previousElementSibling) list.insertBefore(row, row.previousElementSibling);
          }),
          button("下移", () => {
            const next = row.nextElementSibling;
            if (next) list.insertBefore(next, row);
          }),
        );
      }
      actions.appendChild(button("移除", () => {
        row.remove();
        add.focus();
      }));
      row.appendChild(actions);
      list.appendChild(row);
      if (focus) row.querySelector("input").focus();
    }
    const add = button("添加" + label, () => addRow());
    for (const row of initial) addRow(row, false);
    group.append(list, add);
    body.appendChild(group);
    return () => [...list.children].map(row => Object.fromEntries(
      [...row.querySelectorAll("input")].map(input => [input.name, input.value.trim()]),
    ));
  }

  const people = rows("作者", [
    ["name", "姓名", "Lin Chen"],
    ["affiliations", "单位 ID（逗号分隔）", "cs, lab"],
    ["email", "通信邮箱（可选）", "lin@example.org"],
  ], data?.people.length ? data.people.map(person => ({
    ...person, affiliations: person.affiliations.join(", "),
  })) : [{}], true);
  const affiliations = rows("单位", [
    ["id", "单位 ID", "cs"],
    ["name", "单位名称", "Example University"],
  ], data?.affiliations ?? [], false);

  body.appendChild(error);
  const footer = create("footer", "infinite-link-footer");
  const cancel = button("取消", () => dialog.close());
  const save = create("button", "infinite-link-button primary", "保存");
  save.type = "submit";
  footer.append(cancel, save);
  form.append(header, body, footer);
  dialog.appendChild(form);

  form.addEventListener("submit", event => {
    event.preventDefault();
    const authors = {
      people: people().map(person => ({
        name: person.name,
        affiliations: person.affiliations ? person.affiliations.split(",").map(id => id.trim()) : [],
        email: person.email || null,
      })),
      affiliations: affiliations(),
    };
    error.textContent = authors.people.length ? validateAuthors(authors) : "请至少添加一位作者";
    if (error.textContent) return;
    if (onSave(authors) === false) {
      error.textContent = "文档已改变，请关闭后重新编辑";
      return;
    }
    dialog.close();
  });
  dialog.addEventListener("close", () => {
    dialog.remove();
    onClose?.();
  }, { once: true });
  (doc.querySelector(".word-shell") ?? doc.body).appendChild(dialog);
  dialog.showModal();
  dialog.querySelector("input")?.focus();
  return dialog;
}
