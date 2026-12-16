import { openAuthorsDialog } from "../authors_dialog.js";
import { DOMSerializer } from "prosemirror-model";
import { cancelMathRender } from "./math_render_queue.js";
import { openMathEditor, renderMath } from "./math_editor.js";
import { resolveResource } from "../resource_path.js";
import { TableNodeView } from "./tables/format.js";

class ImageNodeView {
  constructor(node, resources) {
    this.node = node;
    this.resources = resources;
    this.dom = document.createElement("img");
    this.dom.className = "infinite-pm-image";
    this.dom.draggable = true;
    this.update(node);
  }

  update(node) {
    if (node.type !== this.node.type) return false;
    this.node = node;
    this.dom.src = resolveResource(this.resources(), node.attrs.src);
    this.dom.alt = node.attrs.alt ?? "";
    this.dom.title = node.attrs.title ?? "";
    this.dom.dataset.markdownSrc = node.attrs.src;
    return true;
  }
}

class MathNodeView {
  constructor(node, displayMode, view, getPos) {
    this.node = node;
    this.displayMode = displayMode;
    this.view = view;
    this.getPos = getPos;
    this.dom = document.createElement(displayMode ? "div" : "span");
    this.dom.className = `infinite-math ${displayMode ? "math-display" : "math-inline"}`;
    this.dom.dataset.mathSource = node.attrs.value;
    this.dom.setAttribute("role", "math");
    this.dom.setAttribute("aria-label", `${displayMode ? "独立" : "行内"}公式，双击或按 Enter 编辑`);
    this.dom.title = "双击编辑 LaTeX 公式";
    this.dom.tabIndex = 0;
    const edit = () => {
      openMathEditor({
        value: this.node.attrs.value,
        displayMode: this.displayMode,
        onSave: (value) => {
          if (value !== this.node.attrs.value) {
            const position = this.getPos();
            if (Number.isInteger(position)) {
              this.view.dispatch(this.view.state.tr.setNodeMarkup(position, undefined, {
                ...this.node.attrs,
                value,
              }));
            }
          }
          this.view.focus();
        },
        onClose: () => this.view.focus(),
      });
    };
    this.dom.addEventListener("dblclick", (event) => {
      event.preventDefault();
      edit();
    });
    this.dom.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      event.stopPropagation();
      edit();
    });
    renderMath(this.dom, node.attrs.value, displayMode);
  }

  update(node) {
    if (node.type !== this.node.type) return false;
    if (node.attrs.value === this.node.attrs.value) return true;
    this.node = node;
    this.dom.dataset.mathSource = node.attrs.value;
    renderMath(this.dom, node.attrs.value, this.displayMode);
    return true;
  }

  destroy() {
    cancelMathRender(this.dom);
  }

  ignoreMutation() {
    return true;
  }
}

class TaskListItemNodeView {
  constructor(node, view, getPos) {
    this.node = node;
    this.view = view;
    this.getPos = getPos;
    this.dom = document.createElement("li");
    this.contentDOM = document.createElement("div");
    this.contentDOM.className = "infinite-task-content";
    this.checkbox = document.createElement("input");
    this.checkbox.type = "checkbox";
    this.checkbox.className = "infinite-task-checkbox";
    this.checkbox.contentEditable = "false";
    this.checkbox.addEventListener("change", () => {
      const position = this.getPos();
      if (!Number.isInteger(position)) return;
      this.view.dispatch(this.view.state.tr.setNodeMarkup(position, undefined, {
        ...this.node.attrs,
        checked: this.checkbox.checked,
      }));
      this.view.focus();
    });
    this.update(node);
  }

  update(node) {
    if (node.type !== this.node.type) return false;
    this.node = node;
    // Keep the editable subtree attached across list-item transactions.
    // Removing it on every keystroke invalidates nested layout and selection.
    if (this.contentDOM.parentNode !== this.dom) this.dom.append(this.contentDOM);
    this.dom.style.marginInlineStart = node.attrs.indent ? `${node.attrs.indent * 2}em` : "";
    if (node.attrs.indent) this.dom.dataset.indent = String(node.attrs.indent);
    else delete this.dom.dataset.indent;
    if (node.attrs.continuation) this.dom.dataset.listContinuation = "true";
    else delete this.dom.dataset.listContinuation;
    if (node.attrs.checked !== null && !node.attrs.continuation) {
      this.checkbox.checked = node.attrs.checked;
      this.dom.dataset.taskChecked = String(node.attrs.checked);
      if (this.checkbox.parentNode !== this.dom) this.dom.prepend(this.checkbox);
    } else {
      delete this.dom.dataset.taskChecked;
      this.checkbox.remove();
    }
    return true;
  }

  stopEvent(event) {
    return event.target === this.checkbox;
  }
}

class AbstractNodeView {
  constructor(node, view, getPos) {
    const { dom, contentDOM } = DOMSerializer.renderSpec(view.dom.ownerDocument, node.type.spec.toDOM(node));
    this.dom = dom;
    this.contentDOM = contentDOM;
    this.node = node;

    const button = dom.ownerDocument.createElement("button");
    button.type = "button";
    button.className = "paper-abstract-edit";
    button.textContent = "编辑标题";
    button.contentEditable = "false";
    this.button = button;
    const controls = dom.ownerDocument.createElement("div");
    controls.className = "paper-abstract-controls";
    controls.contentEditable = "false";
    controls.append(button);
    dom.append(controls);

    button.addEventListener("click", () => {
      if (!view.editable || view.composing || this.input) return;
      const input = dom.ownerDocument.createElement("input");
      input.type = "text";
      input.className = "paper-abstract-title-input";
      input.setAttribute("aria-label", "摘要标题");
      input.placeholder = "留空使用主题默认标题";
      input.value = this.node.attrs.title ?? "";
      input.contentEditable = "false";
      this.input = input;
      button.hidden = true;
      controls.append(input);

      const finish = (save, focus) => {
        if (this.input !== input) return;
        this.input = null;
        input.remove();
        button.hidden = false;
        const title = input.value.replaceAll("\0", "").trim() || null;
        const position = getPos();
        if (save && Number.isInteger(position) && title !== this.node.attrs.title) {
          view.dispatch(view.state.tr.setNodeMarkup(position, undefined, { title })
            .setMeta("infinite-structural-command", true));
        }
        if (focus) button.focus({ preventScroll: true });
      };
      input.addEventListener("blur", () => finish(true, false));
      input.addEventListener("keydown", event => {
        if (event.isComposing || (event.key !== "Enter" && event.key !== "Escape")) return;
        event.preventDefault();
        event.stopPropagation();
        finish(event.key === "Enter", true);
      });
      input.focus();
      input.select();
    });
  }

  update(node) {
    if (node.type !== this.node.type) return false;
    this.node = node;
    if (node.attrs.title) this.dom.dataset.abstractTitle = node.attrs.title;
    else delete this.dom.dataset.abstractTitle;
    return true;
  }

  destroy() {
    this.input = null;
  }

  stopEvent(event) {
    return event.target === this.button || event.target === this.input;
  }

  ignoreMutation(mutation) {
    if (mutation.type === "selection") return false;
    return !this.contentDOM.contains(mutation.target);
  }
}

class AuthorsNodeView {
  constructor(node, view, getPos) {
    const { dom } = DOMSerializer.renderSpec(view.dom.ownerDocument, node.type.spec.toDOM(node));
    this.dom = dom;
    const button = dom.ownerDocument.createElement("button");
    button.type = "button";
    button.className = "paper-author-edit";
    button.textContent = "编辑作者";
    button.addEventListener("click", () => {
      if (!view.editable || view.composing) return;
      this.dialog = openAuthorsDialog({
        ownerDocument: dom.ownerDocument,
        data: node.attrs.data,
        onSave(data) {
          const position = getPos();
          if (view.isDestroyed || !Number.isInteger(position) || view.state.doc.nodeAt(position) !== node) return false;
          view.dispatch(view.state.tr.setNodeMarkup(position, undefined, { data })
            .setMeta("infinite-structural-command", true));
          return true;
        },
        onClose: () => { if (!view.isDestroyed) view.focus(); },
      });
    });
    dom.appendChild(button);
  }

  stopEvent(event) {
    return event.target.classList?.contains("paper-author-edit");
  }

  ignoreMutation() {
    return true;
  }

  destroy() {
    this.dialog?.close();
  }
}

export function createNodeViews(resourceProvider = () => ({})) {
  return {
    footnote_definition(node, view) {
      const { dom, contentDOM } = DOMSerializer.renderSpec(view.dom.ownerDocument, node.type.spec.toDOM(node));
      // Renumbering the non-editable label is presentation, not a text edit.
      const label = dom.querySelector(".footnote-label");
      return { dom, contentDOM, ignoreMutation: mutation => label.contains(mutation.target) };
    },
    authors: (node, view, getPos) => view.editable ? new AuthorsNodeView(node, view, getPos) : null,
    abstract: (node, view, getPos) => view.editable ? new AbstractNodeView(node, view, getPos) : null,
    table: node => new TableNodeView(node),
    image: (node) => new ImageNodeView(node, resourceProvider),
    math_inline: (node, view, getPos) => new MathNodeView(node, false, view, getPos),
    math_block: (node, view, getPos) => new MathNodeView(node, true, view, getPos),
    list_item: (node, view, getPos) => new TaskListItemNodeView(node, view, getPos),
  };
}
