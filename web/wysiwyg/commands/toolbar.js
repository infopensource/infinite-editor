import { openAuthorsDialog } from "../../authors_dialog.js";
import { publishFormat } from "../../ribbon_state.js";
import { Plugin } from "prosemirror-state";
import { lift, setBlockType, toggleMark, wrapIn } from "prosemirror-commands";
import { redo, undo } from "prosemirror-history";
import { liftListItem, wrapInList } from "prosemirror-schema-list";
import { blockCommands } from "./blocks.js";
import { editLink, removeLink } from "./links.js";
import { fontCommand } from "../../font_format.js";
import { setTextAlignment, selectionAlignments } from "./alignment.js";

export function fontFormattingCommand(name, schema) {
  const format = fontCommand(name);
  if (!format) return null;
  return (state, dispatch) => {
    const type = schema.marks[format.type];
    const { from, to, empty, $from } = state.selection;
    if (empty) {
      if (!$from.parent.type.allowsMarkType(type) || schema.marks.code.isInSet(state.storedMarks ?? $from.marks())) return false;
      dispatch?.(state.tr.addStoredMark(type.create({ value: format.value })));
      return true;
    }
    const tr = state.tr;
    state.doc.nodesBetween(from, to, (node, pos, parent) => {
      if (state.selection.excludedFootnotes?.has(pos)) return false;
      if (node.isText && parent.type.allowsMarkType(type) && !schema.marks.code.isInSet(node.marks)) {
        tr.addMark(Math.max(from, pos), Math.min(to, pos + node.nodeSize), type.create({ value: format.value }));
      }
    });
    if (dispatch && tr.docChanged) dispatch(tr.scrollIntoView());
    return tr.docChanged;
  };
}

function publishRichFormat(view) {
  if (!view.dom.ownerDocument.getElementById("selection-format-bridge")) return;
  const { selection, storedMarks, doc } = view.state;
  const { $from, from, to, empty } = selection;
  const markNames = { strong: "bold", em: "italic", strike: "strike", code: "inline_code" };
  const counts = new Map();
  let runs = 0;
  const collect = marks => {
    runs++;
    for (const mark of marks) {
      const name = markNames[mark.type.name];
      if (name) counts.set(name, (counts.get(name) ?? 0) + 1);
    }
  };
  if (empty) collect(storedMarks ?? $from.marks());
  else doc.nodesBetween(from, to, (node, pos) => {
    if (selection.excludedFootnotes?.has(pos)) return false;
    if (node.isText) collect(node.marks);
  });
  const active = new Set(), mixed = [];
  for (const [name, count] of counts) {
    if (count === runs) active.add(name);
    else mixed.push(name);
  }
  const ancestors = { blockquote: "quote", ordered_list: "ordered_list", bullet_list: "unordered_list", code_block: "code_block" };
  for (let depth = $from.depth; depth > 0; depth--) {
    const node = $from.node(depth);
    if (ancestors[node.type.name]) active.add(ancestors[node.type.name]);
    if (node.type.name === "list_item" && node.attrs.checked != null) active.add("task_list");
  }
  const parent = $from.parent;
  const style = parent.type.name === "heading" ? "heading" + parent.attrs.level
    : parent.isTextblock && parent.type.name === "paragraph" ? "paragraph" : "";
  const values = selectionAlignments(view.state, position => {
    const dom = view.nodeDOM(position);
    if (dom?.nodeType !== 1) return "left";
    const { textAlign, direction } = dom.ownerDocument.defaultView.getComputedStyle(dom);
    if (textAlign === "center" || textAlign === "justify" || textAlign === "left" || textAlign === "right") {
      return textAlign;
    }
    return (textAlign === "end") === (direction !== "rtl") ? "right" : "left";
  });
  if (values.size === 1) active.add("align_" + [...values][0]);
  else for (const value of values) mixed.push("align_" + value);
  publishFormat(view.dom.ownerDocument, active, style, mixed);
}

export function fontToolbarPlugin() {
  return new Plugin({
    view(view) {
      const document = view.dom.ownerDocument;
      const update = () => {
        publishRichFormat(view);
        const controls = document.querySelectorAll("[data-font-control]");
        if (!controls.length) return;
        const { from, to, empty, $from } = view.state.selection;
        const values = { font_family: new Set(), font_size: new Set() };
        let applicable = false;
        const collect = (marks, pos, parent) => {
          if (!parent.type.allowsMarkType(view.state.schema.marks.font_family)
            || view.state.schema.marks.code.isInSet(marks)) return;
          applicable = true;
          const dom = view.domAtPos(pos).node;
          const element = dom.nodeType === 1 ? dom : dom.parentElement;
          const style = document.defaultView.getComputedStyle(element);
          values.font_family.add(view.state.schema.marks.font_family.isInSet(marks)?.attrs.value
            ?? style.fontFamily.split(",")[0].trim().replace(/^["']|["']$/gu, ""));
          values.font_size.add(view.state.schema.marks.font_size.isInSet(marks)?.attrs.value
            ?? String(Math.round((parseFloat(style.fontSize) || 14.6667) * 0.75 * 100) / 100));
        };
        if (empty) collect(view.state.storedMarks ?? $from.marks(), from, $from.parent);
        else view.state.doc.nodesBetween(from, to, (node, pos, parent) => {
          if (view.state.selection.excludedFootnotes?.has(pos)) return false;
          if (node.isText) collect(node.marks, Math.max(from, pos), parent);
        });
        for (const control of controls) {
          control.disabled = !applicable;
          if (document.activeElement === control) continue;
          const selected = values[control.dataset.fontControl];
          control.value = selected.size === 1 ? [...selected][0] : "";
          control.placeholder = selected.size > 1 ? "混合" : "默认";
        }
      };
      const observer = new document.defaultView.MutationObserver(update);
      const ribbon = document.querySelector(".ribbon-panel");
      if (ribbon) observer.observe(ribbon, { childList: true, subtree: true });
      const surface = view.dom.closest(".infinite-pm-surface");
      if (surface) observer.observe(surface, { attributes: true, attributeFilter: ["class", "style"] });
      const onBlur = event => { if (event.target.matches?.("[data-font-control]")) update(); };
      document.addEventListener("focusout", onBlur);
      update();
      return { update, destroy() { observer.disconnect(); document.removeEventListener("focusout", onBlur); } };
    },
  });
}

function toggleBlock(type, fallback) {
  return (state, dispatch) => {
    const active = state.selection.$from.parent.type === type;
    return setBlockType(active ? fallback : type)(state, dispatch);
  };
}

function toggleHeading(schema, level) {
  return (state, dispatch) => {
    const parent = state.selection.$from.parent;
    const active = parent.type === schema.nodes.heading && parent.attrs.level === level;
    return setBlockType(
      active ? schema.nodes.paragraph : schema.nodes.heading,
      active ? undefined : { level },
    )(state, dispatch);
  };
}

function toggleBlockquote(schema) {
  return (state, dispatch) => {
    for (let depth = state.selection.$from.depth; depth > 0; depth -= 1) {
      if (state.selection.$from.node(depth).type === schema.nodes.blockquote) {
        return lift(state, dispatch);
      }
    }
    return wrapIn(schema.nodes.blockquote)(state, dispatch);
  };
}

function toggleList(schema, targetType) {
  return (state, dispatch) => {
    const { $from } = state.selection;
    for (let depth = $from.depth; depth > 0; depth -= 1) {
      const node = $from.node(depth);
      if (node.type !== schema.nodes.bullet_list && node.type !== schema.nodes.ordered_list) continue;
      if (node.type === targetType) return liftListItem(schema.nodes.list_item)(state, dispatch);
      if (dispatch) dispatch(state.tr.setNodeMarkup($from.before(depth), targetType));
      return true;
    }
    return wrapInList(targetType)(state, dispatch);
  };
}

function toggleTaskList(schema) {
  return (state, dispatch) => {
    const { $from } = state.selection;
    for (let depth = $from.depth; depth > 0; depth -= 1) {
      const node = $from.node(depth);
      if (node.type !== schema.nodes.list_item) continue;
      if (dispatch) dispatch(state.tr.setNodeMarkup($from.before(depth), undefined, {
        ...node.attrs, checked: node.attrs.checked === null ? false : null,
      }).scrollIntoView());
      return true;
    }
    return wrapInList(schema.nodes.bullet_list)(state, transaction => {
      const selection = transaction.selection.$from;
      for (let depth = selection.depth; depth > 0; depth -= 1) {
        if (selection.node(depth).type === schema.nodes.list_item) {
          transaction.setNodeMarkup(selection.before(depth), undefined, { checked: false });
          break;
        }
      }
      dispatch?.(transaction);
    });
  };
}

function promptFor(label) {
  const value = globalThis.window?.prompt?.(label);
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

export function setParagraphAlignment(textAlign) {
  return setTextAlignment(textAlign);
}

export function alignmentKeyBindings() {
  return Object.fromEntries([["l", "left"], ["e", "center"], ["r", "right"], ["j", "justify"]]
    .map(([key, align]) => [`Mod-${key}`, setParagraphAlignment(align)]));
}

export function toolbarCommands(schema) {
  const blocks = blockCommands(schema);
  return {
    ...Object.fromEntries(["left", "center", "right", "justify"].map(align => [`align_${align}`, setParagraphAlignment(align)])),
    undo,
    redo,
    bold: toggleMark(schema.marks.strong),
    italic: toggleMark(schema.marks.em),
    strike: toggleMark(schema.marks.strike),
    inline_code: toggleMark(schema.marks.code),
    code_block: toggleBlock(schema.nodes.code_block, schema.nodes.paragraph),
    quote: toggleBlockquote(schema),
    unordered_list: toggleList(schema, schema.nodes.bullet_list),
    ordered_list: toggleList(schema, schema.nodes.ordered_list),
    task_list: toggleTaskList(schema),
    link: editLink,
    unlink: removeLink,
    image: (state, dispatch) => {
      const src = promptFor("图片地址");
      return src ? blocks.image({ src, alt: "图片", title: null })(state, dispatch) : false;
    },
    table: blocks.table(),
    hard_break: blocks.hardBreak(),
    horizontal_rule: blocks.horizontalRule(),
    page_break: blocks.pageBreak(),
    abstract: blocks.abstract(),
    authors: (state, dispatch, view) => {
      if (!dispatch || !view) return true;
      openAuthorsDialog({
        ownerDocument: view.dom.ownerDocument,
        onSave(data) {
          if (view.isDestroyed || view.state.doc !== state.doc) return false;
          return blocks.authors(data)(view.state, transaction => dispatch(transaction.setMeta("infinite-structural-command", true)));
        },
        onClose: () => { if (!view.isDestroyed) view.focus(); },
      });
      return true;
    },
    heading1: toggleHeading(schema, 1),
    heading2: toggleHeading(schema, 2),
    heading3: toggleHeading(schema, 3),
    heading4: toggleHeading(schema, 4),
    heading5: toggleHeading(schema, 5),
    heading6: toggleHeading(schema, 6),
    paragraph: setBlockType(schema.nodes.paragraph),
  };
}

// The ribbon lives outside ProseMirror; expose the current textblock selection
// on its alignment buttons without moving focus away from the document.
