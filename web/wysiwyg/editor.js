import { changesPlugin } from './plugins/changes.js';
import { alignmentKeyBindings, fontToolbarPlugin } from "./commands/toolbar.js";
import { MarkdownProjection } from "./markdown/projection.js";
import { baseKeymap, chainCommands } from "prosemirror-commands";
import { history, redo, undo } from "prosemirror-history";
import { keymap } from "prosemirror-keymap";
import { undoInputRule } from "prosemirror-inputrules";
import { Fragment, Slice } from "prosemirror-model";
import { EditorState, Selection } from "prosemirror-state";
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
import { paginationPlugin } from "./plugins/pagination.js";
import { endOfDocumentPlugin } from "./plugins/end_of_document.js";
import { selectionPlugin } from "./plugins/selection.js";
import { handleLocalFileDrop } from "../local_file_drop.js";
import { linkEditorPlugin } from "./commands/links.js";
import { tableEditingPlugin } from "./tables/plugin.js";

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
    tableEditingPlugin(),
    fontToolbarPlugin(),
    changesPlugin({ editor: options.changeEditor }),
    linkEditorPlugin({ onEdit: options.onLinkEdit }),
    markdownInputRules(wysiwygSchema),
    paginationPlugin({ onPageChange: options.onPageChange, schedulerScope: options.schedulerScope }),
    selectionPlugin(),
    endOfDocumentPlugin(),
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
        if (transaction.docChanged) this.options.schedulerScope?.scheduler.contentChanged();
        const previousState = this.view.state;
        const nextState = previousState.apply(transaction);
        this.view.updateState(nextState);
        this.options.onTransaction?.({
          transaction,
          previousState,
          state: nextState,
          getMarkdown: () => this.projection.snapshot(nextState.doc).markdown,
        });
      },
      handleDOMEvents: {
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

  restoreSnapshot(snapshot) {
    const doc = snapshot.doc;
    // Map existing page gaps through the changed blocks. Recreating editor
    // state would remove every gap until the next pagination pass.
    const previous = this.state.doc;
    let first = 0, from = 0, suffix = 0, tail = 0;
    const common = Math.min(previous.childCount, doc.childCount);
    while (first < common && previous.child(first) === doc.child(first)) {
      from += doc.child(first++).nodeSize;
    }
    while (first + suffix < common && previous.child(previous.childCount - 1 - suffix) === doc.child(doc.childCount - 1 - suffix)) {
      suffix++;
      tail += doc.child(doc.childCount - suffix).nodeSize;
    }
    const tr = this.state.tr.replaceWith(from, previous.content.size - tail, doc.content.cut(from, doc.content.size - tail));
    tr.setSelection(Selection.fromJSON(tr.doc, snapshot.selection)).setMeta("addToHistory", false);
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
