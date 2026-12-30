import { toolbarCommands, fontFormattingCommand } from "../commands/toolbar.js";
import { blockCommands } from "../commands/blocks.js";
import { tableDimensions } from "../../table_insert.js";
import { openTablePicker, closeTablePicker } from "../../table_picker.js";
import { tableRibbonCommand } from "../tables/commands.js";
import { tableToolsFor } from "../tables/plugin.js";
import { canUsePipeTable } from "../tables/html.js";
import { cellCaret, tableAt, TableSelection } from "../tables/state.js";
import { MinimalWysiwygEditor, wysiwygSchema } from "../editor.js";
import { remarkReferenceBackend } from "../markdown/backend.js";
import { assertInfiniteAst } from "../markdown/infinite_ast.js";
import { resolveResource } from "../../resource_path.js";
import { Selection, TextSelection } from "prosemirror-state";
import { selectedVisibleText } from "../../selection_text.js";
import { readScrollProgress, restoreScrollProgress, isScrollBoundary, anchorScrollTop } from "../../scroll_progress.js";

export const WYSIWYG_BRIDGE_VERSION = 1;

export class WysiwygBridgeSession {
  constructor({
    host,
    bridge = null,
    ast,
    markdown,
    documentRevision,
    editRevision = 0,
    onChange = null,
    onPageChange = null,
    onSelectionChange = null,
    changeDebounceMs = 120,
    resources = {},
    documentSession = window.InfiniteMarkdownEditor,
    mountId = null,
  }) {
    this.mountId = mountId;
    this.ast = assertInfiniteAst(ast);
    this.documentRevision = documentRevision;
    this.editRevision = editRevision;
    this.bridge = bridge;
    this.onChange = onChange;
    this.onSelectionChange = onSelectionChange;
    this.pendingDocument = null;
    this.pendingDocumentTimer = null;
    this.changeTimer = null;
    this.selectionTimer = null;
    this.lastSelectionText = undefined;
    this.changeDebounceMs = changeDebounceMs;
    this.dirty = false;
    this.destroyed = false;
    this.host = host;
    this.resources = resources;
    this.documentSession = documentSession;
    const initialized = this.documentSession?.initialize?.(
      markdown,
      documentRevision,
      bridge?.id ?? null,
      editRevision,
    );
    if (initialized?.staleDocument) {
      throw new Error("WYSIWYG 收到了早于当前文档会话的快照");
    }
    this.usesSharedHistory = initialized?.ok === true;
    this.scheduler = this.documentSession?.getScheduler?.() ?? null;
    this.scope = this.scheduler?.attach('wysiwyg', host, {
      prepare: target => this.prepareModeSwitch(target), flush: () => this.flushChange('wysiwyg-handoff'),
      // Prepare the rich projection before a plugin commits. Publish it in the
      // same JS turn so subsequent typing cannot start from the old rich doc
      // while the Rust document bridge is still parsing its acknowledgement.
      preparePlugin: markdown => {
        const ast = remarkReferenceBackend.parse(markdown);
        return snapshot => this.setDocument({ ...snapshot, ast });
      },
    }) ?? null;
    const snapshot = this.documentSession?.getSnapshot?.();
    if (this.usesSharedHistory && snapshot?.markdown !== undefined) {
      // Rust parsing and bridge events are asynchronous. A mount prepared from
      // an older snapshot must display the live source session's latest text.
      if (snapshot.markdown !== markdown) {
        markdown = snapshot.markdown;
        this.ast = remarkReferenceBackend.parse(markdown);
      }
      this.editRevision = snapshot.editRevision;
    }
    this.commands = toolbarCommands(wysiwygSchema);
    const backend = { parse: () => this.ast };
    this.editor = new MinimalWysiwygEditor(host, markdown, {
      schedulerScope: this.scope,
      backend,
      resources: () => this.resources,
      sharedHistory: this.usesSharedHistory ? {
        undo: () => this.historyCommand("undo").changed,
        redo: () => this.historyCommand("redo").changed,
      } : null,
      handlePaste: (view, event) => this.handlePaste(view, event),
      onBeforeTransaction: transaction => {
        if (transaction.getMeta("infinite-structural-command")) this.flushChange("wysiwyg-before-structure");
      },
      onTransaction: ({ transaction, previousState, state }) => {
        if (transaction.selectionSet || transaction.docChanged) this.scheduleSelectionChange();
        if (!transaction.docChanged) return;
        if (this.usesSharedHistory && !this.dirty) {
          this.captureHistoryStart(previousState);
        }
        if (!this.usesSharedHistory) this.editRevision += 1;
        this.dirty = true;
        if (transaction.getMeta("infinite-structural-command")) {
          this.flushChange("wysiwyg-structure", "input", true);
          return;
        }
        const before = tableAt(previousState.doc, previousState.selection.from);
        const after = before && tableAt(state.doc, state.selection.from);
        if (after && after.node !== before.node && transaction.mapping.map(before.pos, -1) === after.pos
          && !canUsePipeTable(before.node) && canUsePipeTable(after.node)) {
          this.flushChange("wysiwyg-table-format");
        } else {
          this.scheduleChange();
        }
      },
      onCompositionChange: (active) => {
        if (!active) {
          this.schedulePendingDocument();
          if (this.dirty) this.scheduleChange();
        }
      },
      onBlur: () => this.flushChange("wysiwyg-blur"),
      onLinkEdit: phase => this.flushChange(`wysiwyg-link-${phase}`, "input", true),
      onPageChange,
    });
    if (this.usesSharedHistory && snapshot?.selection) {
      const mapper = this.editor.positionMapper;
      const anchor = mapper.sourceToProseMirror(snapshot.selection.anchor);
      const head = mapper.sourceToProseMirror(snapshot.selection.head);
      const selection = TextSelection.between(
        this.editor.state.doc.resolve(anchor), this.editor.state.doc.resolve(head),
      );
      if (!selection.eq(this.editor.state.selection)) {
        this.editor.view.dispatch(this.editor.state.tr.setSelection(selection));
      }
    }
    this.restoreStoredSelection(snapshot);
    this.cancelScrollRestore = restoreScrollProgress(
      this.scrollContainer(), snapshot?.scrollProgress,
      () => {
        if (this.scope) return this.scope.layoutState === 'idle';
        const state = this.host.closest(".infinite-pm-page")?.dataset.paginationState;
        return !state || state === "idle" || state === "error";
      },
      () => {
        if (!snapshot?.scrollAnchor) return null;
        const { source, offset } = snapshot.scrollAnchor;
        const position = this.editor.positionMapper.sourceToProseMirror(source);
        const scroll = this.scrollContainer();
        return anchorScrollTop(scroll, this.editor.view.coordsAtPos(position).top, offset);
      },
      this.scope,
    );
    this.scheduleSelectionChange();
  }

  scheduleSelectionChange() {
    if (this.scope) {
      this.scope.schedule('selection-status', () => this.publishSelectionChange(), { delay: 80, content: false, keep: true });
      return;
    }
    if (this.selectionTimer || this.destroyed) return;
    this.selectionTimer = setTimeout(() => {
      this.selectionTimer = null;
      this.publishSelectionChange();
    }, 80);
  }

  publishSelectionChange() {
    if (this.destroyed) return;
    const text = selectedVisibleText(this.editor.state);
    if (text === this.lastSelectionText) return;
    this.lastSelectionText = text;
    this.onSelectionChange?.(text === null ? { selected: false } : { selected: true, text });
  }

  handlePaste(view, event) {
    const sourceApi = window.InfiniteMarkdownEditor;
    if (!sourceApi?.clipboardMayContainImage?.(event.clipboardData)) return false;
    event.preventDefault();
    const documentRevision = this.documentRevision;
    sourceApi.requestClipboardImage((path) => {
      if (!path || this.destroyed || this.documentRevision !== documentRevision) return;
      const node = wysiwygSchema.nodes.image.create({ src: path, alt: "粘贴的图片", title: null });
      view.dispatch(view.state.tr.replaceSelectionWith(node, false).scrollIntoView());
      view.focus();
    });
    return true;
  }

  setResources(resources) {
    this.resources = resources ?? {};
    // Recreating node views is unnecessary; a harmless node-markup transaction asks
    // existing image views to resolve their current Markdown paths again.
    this.editor.view.updateState(this.editor.view.state);
    for (const image of this.host.querySelectorAll("img[data-markdown-src]")) {
      image.src = resolveResource(this.resources, image.dataset.markdownSrc);
    }
    return { ok: true };
  }

  scheduleChange() {
    if (this.scope) {
      this.scope.schedule('content-commit', () => this.flushChange('wysiwyg-input'), {
        delay: this.changeDebounceMs, content: false, keep: true,
      });
      return;
    }
    if (this.changeTimer || this.destroyed) return;
    this.changeTimer = setTimeout(() => {
      this.changeTimer = null;
      this.flushChange("wysiwyg-input");
    }, this.changeDebounceMs);
  }

  currentSourceSelection(markdown) {
    const mapper = this.editor.projection.sourceMapper(this.editor.state.doc, markdown);
    this.editor.positionMapper = mapper;
    return this.mapSourceSelection(mapper, this.editor.state.selection);
  }

  mapSourceSelection(mapper, selection) {
    const anchor = selection instanceof TableSelection
      ? cellCaret(selection.$anchor.doc, selection.anchorCell).from : selection.anchor;
    return {
      anchor: mapper.proseMirrorToSource(anchor),
      head: mapper.proseMirrorToSource(selection.head),
    };
  }

  captureHistoryStart(previousState) {
    const markdown = this.documentSession?.getValue?.();
    if (typeof markdown !== "string") return;
    const mapper = this.editor.projection.sourceMapper(previousState.doc, markdown);
    const selection = this.mapSourceSelection(mapper, previousState.selection);
    this.documentSession.setDocumentSelection?.(
      selection.anchor, selection.head, this.richSnapshot(previousState),
    );
  }

  richSnapshot(state = this.editor.state) {
    // ProseMirror documents are immutable and share unchanged subtrees. Keep
    // the node reference instead of copying the entire document on every flush.
    return { doc: state.doc, selection: state.selection.toJSON() };
  }

  scrollContainer() {
    return this.host.closest(".editor-surface") ?? this.host;
  }

  revealHistorySelection(scrollTop) {
    const container = this.scrollContainer();
    const { doc, selection } = this.editor.state;
    this.editor.focus();
    // Restoring the document temporarily removes pagination gaps. Keep the
    // viewport stable until they return, unless the user has moved on.
    container.scrollTop = scrollTop;
    const initial = container.scrollTop;
    const page = this.host.closest(".infinite-pm-page");
    const reveal = () => {
      if (this.destroyed || !this.host.isConnected || container.scrollTop !== initial
        || this.editor.state.doc !== doc || !selection.eq(this.editor.state.selection)
        || !this.editor.view.hasFocus()) return;
      const layout = page?.dataset.paginationState;
      if (layout && layout !== "idle" && layout !== "error") {
        requestAnimationFrame(reveal);
        return;
      }
      container.scrollTop = scrollTop;
      const bounds = container.getBoundingClientRect();
      if (!bounds.height) return;
      const ruler = container.querySelector(":scope > .page-ruler-sticky");
      const visibleTop = Math.max(bounds.top, ruler ? ruler.getBoundingClientRect().bottom : bounds.top);
      const visibleBottom = bounds.bottom;
      if (visibleBottom <= visibleTop) return;
      const caret = this.editor.view.coordsAtPos(selection.head);
      if (caret.bottom < visibleTop || caret.top > visibleBottom) {
        const unscaledHeight = parseFloat(getComputedStyle(container).height) || container.offsetHeight;
        const scale = unscaledHeight ? bounds.height / unscaledHeight : 1;
        container.scrollTop += (caret.top + caret.bottom - visibleTop - visibleBottom) / (2 * scale);
      }
    };
    requestAnimationFrame(reveal);
  }

  flushChange(origin = "wysiwyg-snapshot", userEvent = "input.type", isolate = false) {
    if (this.scope?.tasks.get('content-commit')?.state === 'queued') this.scope.cancel('content-commit');
    if (!this.dirty) return null;
    if (this.scheduler && (!this.scope.active || this.scheduler.scope !== this.scope
      || this.scheduler.documentRevision !== this.documentRevision)) {
      this.dirty = false;
      return null;
    }
    if (this.changeTimer) clearTimeout(this.changeTimer);
    this.changeTimer = null;
    if (this.editor.compositionActive || this.editor.view.composing) {
      if (!this.scope) this.scheduleChange();
      return null;
    }
    const markdown = this.editor.getMarkdown();
    if (this.usesSharedHistory) {
      const result = this.documentSession.replaceAll(
        markdown,
        origin,
        userEvent,
        isolate,
        this.currentSourceSelection(markdown),
        this.richSnapshot(),
      );
      if (!result?.ok) return result ?? null;
      this.dirty = false;
      this.editRevision = result.revision;
      if (!result.changed) return null;
      const envelope = this.changeEnvelope(markdown, origin);
      this.onChange?.(envelope);
      return envelope;
    }
    this.dirty = false;
    return this.emitChange(markdown, origin);
  }

  schedulePendingDocument() {
    if (!this.pendingDocument || this.pendingDocumentTimer || this.destroyed) return;
    this.pendingDocumentTimer = setTimeout(() => {
      this.pendingDocumentTimer = null;
      if (this.editor.compositionActive || this.editor.view.composing) {
        this.schedulePendingDocument();
        return;
      }
      const pending = this.pendingDocument;
      this.pendingDocument = null;
      this.setDocument(pending);
    }, 20);
  }

  changeEnvelope(markdown, origin) {
    return {
      bridge_version: WYSIWYG_BRIDGE_VERSION,
      document_revision: this.documentRevision,
      edit_revision: this.editRevision,
      origin,
      markdown,
    };
  }

  emitChange(markdown, origin) {
    const envelope = this.changeEnvelope(markdown, origin);
    const payload = JSON.stringify(envelope);
    if (this.bridge && this.bridge.value !== payload) {
      this.bridge.value = payload;
      this.bridge.dispatchEvent(new Event("input", { bubbles: true }));
    }
    this.onChange?.(envelope);
    return envelope;
  }

  setDocument(update) {
    if (this.destroyed) return { ok: false, error: "WYSIWYG 会话已销毁" };
    if (update.viewEpoch !== undefined && update.viewEpoch !== null && update.viewEpoch !== this.scope?.epoch) {
      return { ok: true, applied: false, stale: true };
    }
    const current = this.documentSession?.getSnapshot?.();
    if (this.usesSharedHistory && current && (
      update.documentRevision < current.documentRevision
      || (update.documentRevision === current.documentRevision
        && (update.editRevision < current.editRevision || this.dirty))
    )) return { ok: true, applied: false, stale: true };
    if (
      update.documentRevision < this.documentRevision
      || (update.documentRevision === this.documentRevision
        && update.editRevision <= this.editRevision)
    ) {
      return { ok: true, applied: false, stale: true };
    }
    assertInfiniteAst(update.ast);
    if (update.documentRevision !== this.documentRevision) this.cancelScrollRestore?.();
    if (this.editor.compositionActive || this.editor.view.composing) {
      const current = this.pendingDocument;
      if (
        !current
        || update.documentRevision > current.documentRevision
        || (update.documentRevision === current.documentRevision
          && update.editRevision > current.editRevision)
      ) this.pendingDocument = update;
      return { ok: true, applied: false, deferred: true };
    }

    const sameDocument = this.documentRevision === update.documentRevision;
    const alreadyDisplayed = sameDocument
      && (this.editor.getMarkdown() === update.markdown
        // A restored rich snapshot can preserve the original source spelling
        // (e.g. '-' instead of '*'). Its document is already on screen; do not
        // reparse an acknowledgement and remap a blank caret to the next item.
        || (current?.markdown === update.markdown
          && current.richSnapshot?.doc?.eq(this.editor.state.doc)));
    this.ast = update.ast;
    this.documentRevision = update.documentRevision;
    this.editRevision = update.editRevision;
    if (this.changeTimer) clearTimeout(this.changeTimer);
    this.changeTimer = null;
    this.dirty = false;
    this.documentSession?.initialize?.(
      update.markdown,
      update.documentRevision,
      this.bridge?.id ?? null,
      update.editRevision,
    );
    if (alreadyDisplayed) {
      // An asynchronous acknowledgement must not overwrite the restored
      // selection, or a selection the user has moved since the command.
      return { ok: true, applied: true, preservedHistory: true };
    }
    const scrollTop = this.scrollContainer().scrollTop;
    const richSelection = update.richSnapshot?.doc ? null : update.richSnapshot?.selection ?? null;
    let applied;
    if (sameDocument) {
      applied = this.editor.updateMarkdown(update.markdown, {
        selection: update.selection ?? null,
        richSelection,
      });
    } else {
      applied = this.editor.setMarkdown(update.markdown);
      if (applied && update.selection) {
        const mapper = this.editor.refreshPositionMapper(update.markdown, update.ast);
        const anchor = mapper.sourceToProseMirror(update.selection.anchor);
        const head = mapper.sourceToProseMirror(update.selection.head);
        const selection = TextSelection.between(
          this.editor.state.doc.resolve(anchor),
          this.editor.state.doc.resolve(head),
        );
        this.editor.view.dispatch(
          this.editor.state.tr
            .setSelection(selection)
            .setMeta("addToHistory", false),
        );
      }
      if (applied) this.restoreStoredSelection(update);
    }
    if (applied && (update.selection || richSelection)) this.revealHistorySelection(scrollTop);
    return { ok: applied, applied };
  }

  command(name) {
    if (this.destroyed) return { ok: false, changed: false, error: "WYSIWYG 会话已销毁" };
    if (this.editor.compositionActive || this.editor.view.composing) return { ok: true, changed: false, deferred: true };
    if (name === 'table_edit:layout' || name === 'table_edit:delete-menu') {
      const tools = tableToolsFor(this.editor.view);
      const opened = name === 'table_edit:layout' ? tools?.openLayout() : tools?.openDeleteMenu();
      return { ok: true, changed: false, opened: !!opened };
    }
    if (name === 'table_picker') {
      this.flushChange('wysiwyg-before-table-picker');
      const doc = this.editor.state.doc;
      openTablePicker({ onInsert: (rows, columns, header) => {
        if (this.destroyed || this.editor.state.doc !== doc) return;
        blockCommands(wysiwygSchema).table(rows, columns, [], header)(this.editor.state, transaction => this.editor.view.dispatch(transaction.setMeta('infinite-structural-command', true)));
        this.flushChange('wysiwyg-command', 'input', true); this.editor.focus();
      }, onClose: () => { if (!this.destroyed) this.editor.focus(); } });
      return { ok: true, changed: false, opened: true };
    }
    if ((name === "undo" || name === "redo") && this.usesSharedHistory) {
      return this.historyCommand(name);
    }
    const dimensions = tableDimensions(name);
    const command = this.commands[name] ?? tableRibbonCommand(name) ?? fontFormattingCommand(name, wysiwygSchema) ?? (dimensions
      ? blockCommands(wysiwygSchema).table(dimensions.rows, dimensions.columns)
      : null);
    if (!command) return { ok: false, changed: false, error: `未知 WYSIWYG 命令：${name}` };
    this.flushChange("wysiwyg-before-command");
    if (name === "link" || name === "authors") {
      const opened = command(this.editor.state, tr => this.editor.view.dispatch(tr), this.editor.view);
      return { ok: true, changed: false, opened, revision: this.editRevision };
    }
    const changed = command(
      this.editor.state,
      (transaction) => this.editor.view.dispatch(transaction),
      this.editor.view,
    );
    if (changed) {
      this.flushChange("wysiwyg-command", "input", true);
      this.editor.focus();
    }
    return { ok: true, changed, revision: this.editRevision };
  }

  restoreStoredSelection(snapshot) {
    // Persistent records use Markdown as the canonical document and keep the
    // exact ProseMirror selection for blank list items and table selections.
    const rich = snapshot?.richSnapshot;
    if (!rich?.selection || rich.doc) return;
    try {
      const state = this.editor.state;
      const selection = Selection.fromJSON(state.doc, rich.selection);
      if (!selection.eq(state.selection)) this.editor.view.dispatch(
        state.tr.setSelection(selection).setMeta("addToHistory", false));
    } catch { /* A schema change leaves the mapped source selection in place. */ }
  }

  historyCommand(name) {
    if (this.editor.compositionActive || this.editor.view.composing) {
      return { ok: true, changed: false, deferred: true };
    }
    this.flushChange("wysiwyg-before-history");
    const previousMarkdown = this.documentSession?.getSnapshot?.()?.markdown;
    const changed = this.documentSession?.[name]?.() ?? false;
    const snapshot = this.documentSession?.getSnapshot?.();
    if (changed && snapshot?.markdown === previousMarkdown) {
      // Metadata-only history must preserve the live selection and pagination.
      this.editRevision = snapshot.editRevision;
    } else if (changed && snapshot?.richSnapshot?.doc) {
      const scrollTop = this.scrollContainer().scrollTop;
      this.editor.restoreSnapshot(snapshot.richSnapshot);
      this.revealHistorySelection(scrollTop);
    } else if (changed && snapshot) {
      // Source-originated history has no rich snapshot. Project immediately so
      // rapid undo/edit sequences do not wait for an asynchronous Rust echo.
      this.setDocument({
        ...snapshot,
        ast: remarkReferenceBackend.parse(snapshot.markdown),
      });
    }
    return {
      ok: true,
      changed,
      revision: snapshot?.editRevision ?? this.editRevision,
    };
  }

  getViewSnapshot() {
    const { from, to } = this.editor.state.selection;
    const scroll = this.scrollContainer();
    return {
      selection: { from, to },
      scroll_ratio: readScrollProgress(scroll),
      focused: this.editor.view.hasFocus(),
    };
  }

  getSourceViewSnapshot(markdown) {
    const selection = this.currentSourceSelection(markdown);
    const view = this.getViewSnapshot();
    return {
      selection: {
        anchor: selection.anchor,
        head: selection.head,
      },
      scroll_ratio: view.scroll_ratio,
      focused: view.focused,
    };
  }

  getScrollAnchor(markdown) {
    const scroll = this.scrollContainer();
    if (isScrollBoundary(scroll)) return null;
    const bounds = scroll.getBoundingClientRect();
    const content = this.editor.view.dom.getBoundingClientRect();
    const left = Math.max(bounds.left, content.left) + 8;
    // Skip page margins/gaps to find the first visible text line. Its offset
    // inside the viewport is carried to the other mode without moving the caret.
    for (let top = bounds.top + 1; top < bounds.bottom; top += 16) {
      const hit = this.editor.view.posAtCoords({ left, top });
      if (!hit) continue;
      const coords = this.editor.view.coordsAtPos(hit.pos);
      if (coords.bottom < bounds.top || coords.top > bounds.bottom) continue;
      const mapper = this.editor.projection.sourceMapper(this.editor.state.doc, markdown);
      return { source: mapper.proseMirrorToSource(hit.pos), offset: coords.top - bounds.top };
    }
    return null;
  }

  prepareModeSwitch(target) {
    if (this.editor.compositionActive || this.editor.view.composing) {
      return { ok: false, deferred: true, reason: "composition" };
    }
    this.cancelScrollRestore?.();
    this.flushChange("wysiwyg-switch");
    const snapshot = this.usesSharedHistory ? this.documentSession.getSnapshot() : null;
    let markdown = snapshot?.markdown ?? this.editor.getMarkdown();
    if (snapshot && target === "source") {
      const preferred = this.editor.projection.preferMarkdownTables(this.editor.state.doc, markdown, this.ast);
      if (preferred !== markdown) {
        this.captureHistoryStart(this.editor.state);
        const updated = this.documentSession.replaceAll(
          preferred, "wysiwyg-table-source", "input.table-source", true,
          this.currentSourceSelection(preferred), this.richSnapshot(),
        );
        if (updated?.ok) {
          markdown = preferred;
          this.editRevision = updated.revision;
        }
      }
    }
    this.documentSession?.setScrollProgress?.(
      this.documentRevision, readScrollProgress(this.scrollContainer()), this.getScrollAnchor(markdown),
    );
    if (this.usesSharedHistory) {
      const selection = this.currentSourceSelection(markdown);
      this.documentSession.setDocumentSelection?.(
        selection.anchor, selection.head, this.richSnapshot(),
      );
    }
    return {
      ok: true,
      bridge_version: WYSIWYG_BRIDGE_VERSION,
      document_revision: this.documentRevision,
      edit_revision: this.editRevision,
      markdown,
      view: this.getSourceViewSnapshot(markdown),
    };
  }

  async whenReady() {
    if (!this.scope) return { ok: true };
    const task = this.scope.schedule('mount-ready', async job => {
      await this.scope.waitForLayout(job.signal);
      if (!job.current() || !this.host.isConnected) throw new DOMException('Editor unmounted', 'AbortError');
      this.scheduler.completeMount(this.scope);
      return { ok: true, view_epoch: this.scope.epoch };
    }, { content: false, keep: true });
    const result = await task.promise;
    return result.status === 'completed' ? result.value
      : { ok: false, cancelled: result.status === 'cancelled', error: result.value?.message ?? '编辑视图已失效' };
  }

  destroy() {
    if (this.destroyed) return { ok: true, destroyed: false };
    closeTablePicker();
    this.cancelScrollRestore?.();
    this.flushChange("wysiwyg-destroy");
    this.scope?.dispose();
    this.editor.destroy();
    this.destroyed = true;
    this.pendingDocument = null;
    if (this.pendingDocumentTimer) clearTimeout(this.pendingDocumentTimer);
    this.pendingDocumentTimer = null;
    if (this.changeTimer) clearTimeout(this.changeTimer);
    this.changeTimer = null;
    if (this.selectionTimer) clearTimeout(this.selectionTimer);
    this.selectionTimer = null;
    this.dirty = false;
    return { ok: true, destroyed: true };
  }
}
