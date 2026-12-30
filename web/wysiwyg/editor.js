import { changesPlugin } from './plugins/changes.js';
import { alignmentKeyBindings, fontToolbarPlugin } from "./commands/toolbar.js";
import { MarkdownProjection } from "./markdown/projection.js";
import { baseKeymap, chainCommands } from "prosemirror-commands";
import { history, redo, undo } from "prosemirror-history";
import { keymap } from "prosemirror-keymap";
import { undoInputRule } from "prosemirror-inputrules";
import { Fragment, Slice } from "prosemirror-model";
import { EditorState, Selection, TextSelection } from "prosemirror-state";
import { EditorView } from "prosemirror-view";
import { listKeyBindings } from "./commands/lists.js";
import { blockKeyBindings } from "./commands/blocks.js";
import {
  parseMarkdown,
  parseMarkdownWithMapping,
  serializeMarkdown,
  serializeMarkdownSlice,
} from "./markdown.js";
import { MarkdownPositionMapper } from "./markdown/position_mapper.js";
import { wysiwygSchema } from "./schema.js";
import { createNodeViews } from "./node_views.js";
import { markdownInputRules } from "./plugins/input_rules.js";
import { paginationKey, paginationPlugin } from "./plugins/pagination.js";
import { endOfDocumentPlugin } from "./plugins/end_of_document.js";
import { flushNativeSelection, selectionPlugin } from "./plugins/selection.js";
import { handleLocalFileDrop } from "../local_file_drop.js";
import { linkEditorPlugin } from "./commands/links.js";
import { tableEditingPlugin } from "./tables/plugin.js";
import { footnoteDeletionPlugin } from "./footnotes.js";
import { footnoteSelectionPlugin } from "./plugins/footnote_selection.js";

function diffChildren(tr, contentStart, oldParent, newParent) {
  const oldCount = oldParent.childCount;
  const newCount = newParent.childCount;
  let prefix = 0;
  let cursor = contentStart;
  while (
    prefix < oldCount
    && prefix < newCount
    && oldParent.child(prefix).eq(newParent.child(prefix))
  ) {
    cursor += oldParent.child(prefix).nodeSize;
    prefix += 1;
  }
  let suffix = 0;
  while (
    prefix + suffix < oldCount
    && prefix + suffix < newCount
    && oldParent.child(oldCount - 1 - suffix).eq(newParent.child(newCount - 1 - suffix))
  ) {
    suffix += 1;
  }
  const oldEnd = oldCount - suffix;
  const newEnd = newCount - suffix;
  if (prefix === oldEnd && prefix === newEnd) return;
  if (oldEnd - prefix === newEnd - prefix) {
    for (let i = prefix; i < oldEnd; i += 1) {
      const oldChild = oldParent.child(i);
      const newChild = newParent.child(i);
      diffNode(tr, cursor, oldChild, newChild);
      cursor += newChild.nodeSize;
    }
    return;
  }
  let oldSpan = 0;
  for (let i = prefix; i < oldEnd; i += 1) oldSpan += oldParent.child(i).nodeSize;
  let newFrom = 0;
  for (let i = 0; i < prefix; i += 1) newFrom += newParent.child(i).nodeSize;
  let newTo = newFrom;
  for (let i = prefix; i < newEnd; i += 1) newTo += newParent.child(i).nodeSize;
  tr.replaceWith(cursor, cursor + oldSpan, newParent.content.cut(newFrom, newTo));
}

function diffNode(tr, pos, oldNode, newNode) {
  if (oldNode === newNode || oldNode.eq(newNode)) return;
  if (oldNode.isText || oldNode.type !== newNode.type) {
    tr.replaceWith(pos, pos + oldNode.nodeSize, newNode);
    return;
  }
  if (!oldNode.sameMarkup(newNode)) {
    tr.setNodeMarkup(pos, undefined, newNode.attrs, newNode.marks);
  }
  if (oldNode.isLeaf) return;
  if (oldNode.inlineContent) {
    const diffStart = oldNode.content.findDiffStart(newNode.content);
    if (diffStart === null) return;
    const diffEnd = oldNode.content.findDiffEnd(newNode.content);
    if (diffEnd === null) return;
    const overlap = diffStart - Math.min(diffEnd.a, diffEnd.b);
    const endA = overlap > 0 ? diffEnd.a + overlap : diffEnd.a;
    const endB = overlap > 0 ? diffEnd.b + overlap : diffEnd.b;
    tr.replaceWith(pos + 1 + diffStart, pos + 1 + endA, newNode.content.cut(diffStart, endB));
    return;
  }
  diffChildren(tr, pos + 1, oldNode, newNode);
}

function applyDocumentDiff(state, targetDoc) {
  if (state.doc.eq(targetDoc)) return state.tr;
  const tr = state.tr;
  try {
    diffChildren(tr, 0, state.doc, targetDoc);
  } catch {
    return state.tr.replaceWith(0, state.doc.content.size, targetDoc.content);
  }
  if (!tr.doc.eq(targetDoc)) {
    return state.tr.replaceWith(0, state.doc.content.size, targetDoc.content);
  }
  return tr;
}

function stripPastedFonts(content) {
  const { font_family, font_size } = wysiwygSchema.marks;
  const children = [];
  content.forEach(node => {
    if (!node.isLeaf) node = node.copy(stripPastedFonts(node.content));
    children.push(node.mark(font_size.removeFromSet(font_family.removeFromSet(node.marks))));
  });
  return Fragment.fromArray(children);
}

function editorPlugins(options = {}) {
  const sharedHistory = options.sharedHistory;
  return [
    ...(sharedHistory ? [] : [history()]),
    footnoteSelectionPlugin(paginationKey),
    tableEditingPlugin(),
    footnoteDeletionPlugin(options.noteKind),
    fontToolbarPlugin(),
    changesPlugin({ editor: options.changeEditor }),
    linkEditorPlugin({ onEdit: options.onLinkEdit }),
    markdownInputRules(wysiwygSchema),
    paginationPlugin({ onPageChange: options.onPageChange, schedulerScope: options.schedulerScope }),
    selectionPlugin(),
    endOfDocumentPlugin(paginationKey),
    keymap({ Backspace: undoInputRule }),
    keymap(blockKeyBindings(wysiwygSchema)),
    keymap({ Enter: (state, dispatch, view) => {
      const align = state.selection.$from.parent.attrs.textAlign;
      const indent = state.selection.$from.parent.attrs.indent;
      return chainCommands(listKeyBindings(wysiwygSchema).Enter, baseKeymap.Enter)(state, dispatch && (tr => {
        const { $from } = tr.selection;
        if (!tr.getMeta("infinite-level-exit") && (align || indent)
          && ["paragraph", "heading"].includes($from.parent.type.name)) {
          tr.setNodeMarkup($from.before(), undefined, { ...$from.parent.attrs, textAlign: align, indent: indent ?? 0 });
        }
        dispatch(tr);
      }), view);
    } }),
    keymap(listKeyBindings(wysiwygSchema)),
    keymap(sharedHistory
      ? {
          "Mod-z": () => sharedHistory.undo(),
          "Mod-y": () => sharedHistory.redo(),
          "Shift-Mod-z": () => sharedHistory.redo(),
        }
      : {
          "Mod-z": undo,
          "Mod-y": redo,
          "Shift-Mod-z": redo,
        }),
    keymap(alignmentKeyBindings()),
    keymap(baseKeymap),
  ];
}

export function createEditorState(markdown, options = {}) {
  return EditorState.create({
    schema: wysiwygSchema,
    doc: parseMarkdown(markdown, options.backend),
    plugins: editorPlugins(options),
  });
}

export class MinimalWysiwygEditor {
  constructor(host, markdown, options = {}) {
    if (!(host instanceof HTMLElement)) {
      throw new TypeError("MinimalWysiwygEditor 需要一个 HTMLElement host");
    }

    this.host = host;
    this.options = { ...options, changeEditor: () => this };
    this.compositionActive = false;
    const mountStarted = performance.now();
    const parsed = parseMarkdownWithMapping(markdown, options.backend);
    const parsedAt = performance.now();
    this.positionMapper = parsed.mapper;
    this.projection ??= new MarkdownProjection();
    this.projection.remember(parsed.document, markdown, parsed.mapper);
    let heldDelete = null;
    this.view = new EditorView(host, {
      state: EditorState.create({
        schema: wysiwygSchema,
        doc: parsed.document,
        plugins: editorPlugins(this.options),
      }),
      clipboardTextSerializer: (slice) => serializeMarkdownSlice(slice),
      transformPasted(slice, _view, plainText) {
        // Plain text gets its marks from the insertion point, not the clipboard.
        if (plainText) return slice;
        return new Slice(stripPastedFonts(slice.content), slice.openStart, slice.openEnd);
      },
      nodeViews: createNodeViews(() => this.options.resources?.() ?? {}),
      handlePaste: (view, event, slice) => (
        this.options.handlePaste?.(view, event, slice) ?? false
      ),
      handleDrop: (_view, event, slice) => handleLocalFileDrop(
        event,
        slice.content.textBetween(0, slice.content.size, "\n"),
      ),
      dispatchTransaction: (transaction) => {
        this.options.onBeforeTransaction?.(transaction);
        const previousState = this.view.state;
        const { state: nextState, transactions } = previousState.applyTransaction(transaction);
        if (!transactions.length) {
          this.view.updateState(previousState);
          return;
        }
        if (transaction.docChanged) this.options.schedulerScope?.scheduler.contentChanged();
        this.view.updateState(nextState);
        this.options.onTransaction?.({
          transaction,
          previousState,
          state: nextState,
          getMarkdown: () => this.projection.snapshot(nextState.doc).markdown,
        });
      },
      handleDOMEvents: {
        keydown: (view, event) => {
          if (event.key !== "Backspace" && event.key !== "Delete") {
            heldDelete = null;
            return false;
          }
          // Keep editing local. Dioxus Desktop forwards bubbling events to Rust
          // synchronously, even though the document has its own change bridge.
          event.stopPropagation();
          if (view.composing || event.isComposing || event.keyCode === 229) return false;
          if (!event.repeat) {
            heldDelete = event.key;
            return false;
          }
          // Never replay a backlog of auto-repeat after a slow layout, keyup
          // or new input. Leave fresh repeats to the normal keymaps and browser.
          if (heldDelete !== event.key || (event.timeStamp !== 0 && performance.now() - event.timeStamp > 100)) {
            event.preventDefault();
            return true;
          }
          return false;
        },
        keyup: (_view, event) => {
          if (event.key === heldDelete) heldDelete = null;
          return false;
        },
        input: (view, event) => {
          if (event.target === view.dom) {
            // The bridge publishes document changes separately from native input.
            event.stopPropagation();
            if (event.inputType?.startsWith("insert")) heldDelete = null;
          }
          return false;
        },
        paste: (view) => {
          // A native click can move the caret before selectionchange arrives.
          // Flush the DOM observer before ProseMirror reads the paste target.
          flushNativeSelection(view);
          return false;
        },
        beforeinput: (_view, event) => {
          if (!this.options.sharedHistory) return false;
          if (event.inputType === "historyUndo") {
            event.preventDefault();
            return this.options.sharedHistory.undo();
          }
          if (event.inputType === "historyRedo") {
            event.preventDefault();
            return this.options.sharedHistory.redo();
          }
          return false;
        },
        compositionstart: () => {
          heldDelete = null;
          this.compositionActive = true;
          this.options.onCompositionChange?.(true);
          return false;
        },
        compositionend: () => {
          this.compositionActive = false;
          this.options.onCompositionChange?.(false);
          return false;
        },
        blur: () => {
          heldDelete = null;
          this.options.onBlur?.();
          return false;
        },
      },
    });
    this.mountMetrics = { modelMs: parsedAt - mountStarted, viewMs: performance.now() - parsedAt };
  }

  get state() {
    return this.view.state;
  }

  getMarkdown() {
    return this.projection.snapshot(this.view.state.doc).markdown;
  }

  refreshPositionMapper(markdown, ast) {
    this.positionMapper = new MarkdownPositionMapper(ast, this.view.state.doc, markdown);
    this.projection.remember(this.view.state.doc, markdown, this.positionMapper);
    return this.positionMapper;
  }

  setMarkdown(markdown) {
    if (this.compositionActive || this.view.composing) return false;
    const parsed = parseMarkdownWithMapping(markdown, this.options.backend);
    this.positionMapper = parsed.mapper;
    this.projection ??= new MarkdownProjection();
    this.projection.remember(parsed.document, markdown, parsed.mapper);
    this.view.updateState(EditorState.create({
      schema: wysiwygSchema,
      doc: parsed.document,
      plugins: editorPlugins(this.options),
    }));
    return true;
  }

  updateMarkdown(markdown, { selection = null, richSelection = null } = {}) {
    if (this.compositionActive || this.view.composing) return false;
    const parsed = parseMarkdownWithMapping(markdown, this.options.backend);
    this.positionMapper = parsed.mapper;
    this.projection ??= new MarkdownProjection();
    this.projection.remember(parsed.document, markdown, parsed.mapper);
    const tr = applyDocumentDiff(this.state, parsed.document);
    let nextSelection = null;
    if (richSelection) {
      try {
        nextSelection = Selection.fromJSON(tr.doc, richSelection);
      } catch {
        nextSelection = null;
      }
    }
    if (!nextSelection && selection) {
      const anchor = parsed.mapper.sourceToProseMirror(selection.anchor);
      const head = parsed.mapper.sourceToProseMirror(selection.head);
      nextSelection = TextSelection.between(
        tr.doc.resolve(anchor),
        tr.doc.resolve(head),
      );
    }
    if (nextSelection) tr.setSelection(nextSelection);
    tr.setMeta("addToHistory", false).setMeta("infinite-preserve-pagination", true);
    this.view.updateState(this.state.apply(tr));
    return true;
  }

  restoreSnapshot(snapshot) {
    // Apply the minimal document diff so unchanged blocks, inline page gaps,
    // and floating footnote node decorations survive history traversal.
    const tr = applyDocumentDiff(this.state, snapshot.doc);
    tr.setSelection(Selection.fromJSON(tr.doc, snapshot.selection))
      .setMeta("addToHistory", false)
      .setMeta("infinite-preserve-pagination", true);
    this.view.updateState(this.state.apply(tr));
  }

  focus() {
    this.view.focus();
  }

  destroy() {
    this.view.destroy();
  }
}

export { parseMarkdown, serializeMarkdown, wysiwygSchema };
