import { Fragment, Schema, Slice } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { EditorView } from "prosemirror-view";
import { baseKeymap, toggleMark } from "prosemirror-commands";
import { history, undo, redo } from "prosemirror-history";
import { keymap } from "prosemirror-keymap";
import { wysiwygSchema } from "./schema.js";
import { markdownFromDocument } from "./markdown/serializer.js";

// Use the body editor's marks, but keep note editing and undo local to the dialog.
const schema = new Schema({
  nodes: {
    doc: { content: "paragraph" },
    paragraph: { content: "inline*", toDOM: () => ["p", 0], parseDOM: [{ tag: "p" }, { tag: "div" }] },
    text: { group: "inline" },
    hard_break: { inline: true, group: "inline", toDOM: () => ["br"], parseDOM: [{ tag: "br" }] },
  },
  marks: Object.fromEntries(["em", "strong", "strike"].map(name => [name, wysiwygSchema.marks[name].spec])),
});

const formats = [
  ["strong", "粗体", "B", "Mod-b"],
  ["em", "斜体", "I", "Mod-i"],
  ["strike", "删除线", "S", "Mod-Shift-x"],
];

export function mountNoteEditor(host, onChange) {
  const toolbar = document.createElement("div");
  toolbar.className = "note-format";
  toolbar.setAttribute("role", "group");
  toolbar.setAttribute("aria-label", "引注格式");
  const lineBreak = (state, dispatch) => {
    dispatch(state.tr.replaceSelectionWith(schema.nodes.hard_break.create()).scrollIntoView());
    return true;
  };
  const keys = { "Mod-z": undo, "Mod-Shift-z": redo, "Mod-y": redo, Enter: lineBreak, "Shift-Enter": lineBreak };
  const buttons = formats.map(([name, title, text, key]) => {
    const mark = schema.marks[name];
    const command = keys[key] = toggleMark(mark, null, { removeWhenPresent: false });
    const button = document.createElement("button");
    button.type = "button";
    button.title = title;
    button.dataset.mark = name;
    button.setAttribute("aria-label", title);
    button.textContent = text;
    button.onmousedown = event => event.preventDefault();
    button.onclick = () => {
      if (view.composing) return;
      command(view.state, view.dispatch);
      view.focus();
    };
    toolbar.append(button);
    return { button, mark };
  });
  function refresh(state) {
    const { from, to, empty, $from } = state.selection;
    for (const { button, mark } of buttons) {
      const active = empty ? mark.isInSet(state.storedMarks || $from.marks()) : state.doc.rangeHasMark(from, to, mark);
      button.setAttribute("aria-pressed", String(!!active));
    }
  }
  const view = new EditorView(host, {
    state: EditorState.create({ schema, plugins: [history(), keymap(keys), keymap(baseKeymap)] }),
    attributes: { class: "note-editor", tabindex: "0", role: "textbox", "aria-label": "引注内容", "aria-multiline": "true" },
    dispatchTransaction(tr) {
      view.updateState(view.state.apply(tr));
      refresh(view.state);
      if (tr.docChanged) onChange?.();
    },
    handlePaste(view, _event, slice) {
      const nodes = [];
      slice.content.forEach((node, _, index) => {
        if (node.isInline) nodes.push(node);
        else {
          if (index) nodes.push(schema.nodes.hard_break.create());
          node.forEach(child => nodes.push(child));
        }
      });
      view.dispatch(view.state.tr.replaceSelection(new Slice(Fragment.fromArray(nodes), 0, 0)).scrollIntoView());
      return true;
    },
  });
  view.dom.addEventListener('infinite-local-command', ({ detail }) => {
    const command = { bold: keys['Mod-b'], italic: keys['Mod-i'], strike: keys['Mod-Shift-x'], undo, redo }[detail];
    if (!view.composing) command?.(view.state, view.dispatch);
  });
  host.append(toolbar);
  refresh(view.state);
  return {
    focus: () => view.focus(),
    inline: () => view.state.doc.textContent.trim() ? view.state.doc.firstChild.content.toJSON() : null,
    markdown: () => view.state.doc.textContent.trim() ? markdownFromDocument(view.state.doc) : "",
    destroy() { view.destroy(); toolbar.remove(); },
  };
}

export function installNoteInput() {
  const host = document.getElementById("note-input");
  if (!host || host.noteEditor) return;
  const editor = host.noteEditor = mountNoteEditor(host, () => {
    host.dispatchEvent(new Event("input", { bubbles: true }));
  });
  editor.focus();
  // The dialog focus trap initially targets the first native control.
  requestAnimationFrame(() => {
    if (host.isConnected && document.activeElement === host.querySelector("button")) editor.focus();
  });
  const observer = new MutationObserver(() => {
    if (host.isConnected) return;
    observer.disconnect();
    editor.destroy();
  });
  observer.observe(document.body, { childList: true, subtree: true });
}
