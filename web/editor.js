import { DocumentHistory } from './document_history.js';
import { historyDialog } from './history_dialog.js';
import { installShortcuts } from "./shortcuts.js";
import { publishFormat } from "./ribbon_state.js";
import { openAuthorsDialog } from "./authors_dialog.js";
import { authorsMarkdown } from "./wysiwyg/markdown/authors.js";
import { documentChanges } from './changes/store.js';
import { fontCommand, fontSpan } from './font_format.js';
import { installFontPicker } from './font_picker.js';
import { parsePaperBlock } from "./wysiwyg/markdown/paper_block.js";

if (typeof window !== "undefined") {
  if (document.body) installFontPicker(window);
  else document.addEventListener("DOMContentLoaded", () => installFontPicker(window), { once: true });
}
import { installChangeSurface } from './changes/surface.js';
import { sourceChanges } from './changes/codemirror.js';
import { findTextMatches, searchIndex } from "./text_search.js";
import { readPageFurniture, publishPageFurniture } from "./page_furniture.js";
import { openPageFurnitureDialog } from "./page_furniture_dialog.js";
import { minimalTextChange } from "./text_change.js";
import { tableDimensions, tableMarkdown } from "./table_insert.js";
import { gridTableMarkdown, sourceTableFormat } from "./source_table_format.js";
import { openTablePicker, closeTablePicker } from "./table_picker.js";
import { handleLocalFileDrop } from "./local_file_drop.js";
import { openLinkDialog } from "./link_dialog.js";
import { markdownImage, markdownLink, sourceLinkContext } from "./markdown_links.js";
import { readScrollProgress, restoreScrollProgress, sourceScrollAnchor, sourceAnchorScrollTop } from "./scroll_progress.js";
import { documentScheduler } from "./document_scheduler.js";
import { renderScheduledPreview } from "./preview_scheduler.js";
import { Compartment, EditorSelection, EditorState, StateEffect, StateField, Transaction } from "@codemirror/state";
import {
  EditorView,
  keymap,
  lineNumbers,
  highlightActiveLine,
  highlightActiveLineGutter,
  drawSelection
} from "@codemirror/view";
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
  isolateHistory,
  invertedEffects,
  redoDepth,
  undoDepth,
  redo,
  undo
} from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { GFM } from "@lezer/markdown";
import {
  syntaxHighlighting,
  defaultHighlightStyle,
  bracketMatching,
  indentOnInput,
  syntaxTree
} from "@codemirror/language";

const views = new Map();
const scrollSyncs = new Map();
const pendingScrollSyncs = new Map();
let controller = null;
const parkedEditors = new Map();
let sourceLinkDialog = null;
const sourceLanguage = new Compartment();
// One history owns both surfaces. Rich snapshots are inverted with the same
// CodeMirror event as its text, so grouping can never diverge between engines.
const historySlot = new Compartment();
const historyOptions = () => history({ minDepth: 1000 });
const richSnapshotEffect = StateEffect.define();
const richSnapshotField = StateField.define({
  create: () => null,
  update(value, transaction) {
    if (transaction.docChanged || transaction.selection) value = null;
    for (const effect of transaction.effects) {
      if (effect.is(richSnapshotEffect)) value = effect.value;
    }
    return value;
  },
});
const pageFurnitureEffect = StateEffect.define();
const pageFurnitureField = StateField.define({
  create: () => readPageFurniture(),
  update(value, transaction) {
    for (const effect of transaction.effects) if (effect.is(pageFurnitureEffect)) value = effect.value;
    return value;
  },
});
const pendingClipboardImagePastes = new Map();
let clipboardPasteRequest = 0;
let selectionStatusTimer = null;

function selectionStatusBridge() {
  return document.getElementById("selection-status-bridge");
}

function emitSelectionStatus() {
  selectionStatusTimer = null;
  if (!controller) return;
  const { from, to, empty } = controller.state.selection.main;
  const status = empty
    ? { selected: false }
    : { selected: true, markdown: controller.state.doc.sliceString(from, to) };
  const payload = JSON.stringify(status);
  const bridge = selectionStatusBridge();
  if (!bridge || bridge.value === payload) return;
  bridge.value = payload;
  bridge.dispatchEvent(new Event("input", { bubbles: true }));
}

function scheduleSelectionStatus() {
  if (selectionStatusTimer) clearTimeout(selectionStatusTimer);
  selectionStatusTimer = null;
  const scope = documentScheduler().scope;
  // Rich selections send visible text from their own model. A delayed source
  // projection must not overwrite that status after a view handoff.
  if (scope) {
    if (scope.mode === 'source') scope.schedule('selection-status', emitSelectionStatus,
      { delay: 80, content: false, keep: true });
    return;
  }
  selectionStatusTimer = setTimeout(emitSelectionStatus, 80);
}

function clipboardMayContainImage(clipboardData) {
  const bridge = document.getElementById("clipboard-paste-bridge");
  if (bridge?.dataset.nativeClipboard !== "true") return false;
  const text = clipboardData?.getData?.("text/plain") ?? "";
  const html = clipboardData?.getData?.("text/html") ?? "";
  if (/<img[\s>]/i.test(html)) return true;
  for (let index = 0; index < Number(clipboardData?.types?.length ?? 0); index += 1) {
    const type = clipboardData.types[index] ?? clipboardData.types.item?.(index);
    if (String(type).startsWith("image/")) return true;
  }
  return text.length === 0;
}

function requestClipboardImage(onImage) {
  const bridge = document.getElementById("clipboard-paste-bridge");
  if (!bridge) return false;
  const requestId = ++clipboardPasteRequest;
  const timeout = setTimeout(() => pendingClipboardImagePastes.delete(requestId), 10000);
  pendingClipboardImagePastes.set(requestId, { onImage, timeout });
  bridge.value = JSON.stringify({ request_id: requestId });
  bridge.dispatchEvent(new Event("input", { bubbles: true }));
  return true;
}

function completeClipboardImagePaste(requestId, path) {
  const pending = pendingClipboardImagePastes.get(requestId);
  if (!pending) return false;
  pendingClipboardImagePastes.delete(requestId);
  clearTimeout(pending.timeout);
  pending.onImage(path);
  return true;
}

function clamp(value, minimum, maximum) {
  return Math.min(maximum, Math.max(minimum, value));
}

function interpolate(points, value, fromKey, toKey) {
  if (points.length < 2) return 0;
  const bounded = clamp(value, points[0][fromKey], points.at(-1)[fromKey]);
  let low = 0;
  let high = points.length - 1;
  while (low + 1 < high) {
    const middle = Math.floor((low + high) / 2);
    if (points[middle][fromKey] <= bounded) low = middle;
    else high = middle;
  }
  const start = points[low];
  const end = points[high];
  const distance = end[fromKey] - start[fromKey];
  if (distance <= 0) return start[toKey];
  const progress = (bounded - start[fromKey]) / distance;
  return start[toKey] + progress * (end[toKey] - start[toKey]);
}

function disconnectScrollSync(hostId) {
  const sync = scrollSyncs.get(hostId);
  if (!sync) return;
  sync.source.removeEventListener("scroll", sync.onSourceScroll);
  sync.preview.removeEventListener("scroll", sync.onPreviewScroll);
  sync.observer.disconnect();
  if (sync.frame) cancelAnimationFrame(sync.frame);
  scrollSyncs.delete(hostId);
}

function connectScrollSync(hostId, previewId) {
  const view = views.get(hostId)?.view;
  const preview = document.getElementById(previewId);
  if (!view || !preview) return { ok: false, error: "找不到源码编辑器或预览区" };

  const existing = scrollSyncs.get(hostId);
  if (existing?.preview === preview && existing.source === view.scrollDOM) {
    existing.refresh();
    return { ok: true, reused: true };
  }
  disconnectScrollSync(hostId);

  const sync = {
    source: view.scrollDOM,
    preview,
    view,
    side: "source",
    frame: 0,
    ignoreSource: null,
    ignorePreview: null,
  };

  const buildPoints = () => {
    const sourceMax = Math.max(0, sync.source.scrollHeight - sync.source.clientHeight);
    const previewMax = Math.max(0, preview.scrollHeight - preview.clientHeight);
    const previewRect = preview.getBoundingClientRect();
    const sourceRect = sync.source.getBoundingClientRect();
    const sourceOrigin = view.documentTop - sourceRect.top
      - sync.source.clientTop + sync.source.scrollTop;
    const previewOrigin = preview.scrollTop - previewRect.top - preview.clientTop;
    const points = [{ source: 0, preview: 0 }];
    const addPoint = (source, target) => {
      const previous = points.at(-1);
      if (source > previous.source && target > previous.preview
        && source < sourceMax && target < previewMax) {
        points.push({ source, preview: target });
      }
    };

    const rendered = preview.classList.contains("preview-ready")
      ? preview.querySelector("#markdown-math-preview")
      : preview.querySelector(".markdown-preview-staging")
        ?? preview.querySelector(".markdown-rendered-html");
    for (const node of rendered?.querySelectorAll("[data-markdown-from]") ?? []) {
      const position = Number(node.dataset.markdownFrom);
      if (!Number.isFinite(position)) continue;
      const source = view.lineBlockAt(clamp(position, 0, view.state.doc.length)).top + sourceOrigin;
      const targetRect = node.getBoundingClientRect();
      addPoint(source, targetRect.top + previewOrigin);
      // Text and the blank lines/margins after it occupy different proportions
      // in the two panes. Map block ends too, instead of stretching both as one.
      const end = Number(node.dataset.markdownTo);
      if (Number.isFinite(end) && end > position) {
        const lastLine = view.lineBlockAt(clamp(end - 1, 0, view.state.doc.length));
        addPoint(lastLine.bottom + sourceOrigin, targetRect.bottom + previewOrigin);
      }
    }

    const previous = points.at(-1);
    if (sourceMax > previous.source || previewMax > previous.preview) {
      points.push({ source: sourceMax, preview: previewMax });
    }
    return points;
  };

  const schedule = (side) => {
    sync.side = side;
    if (sync.frame) return;
    sync.frame = requestAnimationFrame(() => {
      sync.frame = 0;
      // Wrapping, virtualized line measurements and images can all change
      // independently of the outer pane's dimensions.
      const points = buildPoints();
      if (sync.side === "source") {
        const target = interpolate(points, sync.source.scrollTop, "source", "preview");
        sync.ignorePreview = target;
        preview.scrollTop = target;
      } else {
        const target = interpolate(points, preview.scrollTop, "preview", "source");
        sync.ignoreSource = target;
        sync.source.scrollTop = target;
      }
    });
  };
  sync.refresh = () => {
    // Publishing a preview may clamp its scroll offset. That browser-generated
    // scroll is not a request to move the source editor.
    sync.ignorePreview = preview.scrollTop;
    schedule(sync.side);
  };

  sync.onSourceScroll = () => {
    if (sync.ignoreSource !== null && Math.abs(sync.source.scrollTop - sync.ignoreSource) < 2) {
      sync.ignoreSource = null;
      return;
    }
    sync.ignoreSource = null;
    schedule("source");
  };
  sync.onPreviewScroll = () => {
    if (sync.ignorePreview !== null && Math.abs(preview.scrollTop - sync.ignorePreview) < 2) {
      sync.ignorePreview = null;
      return;
    }
    sync.ignorePreview = null;
    schedule("preview");
  };
  sync.observer = typeof ResizeObserver === "undefined"
    ? { observe() {}, disconnect() {} }
    : new ResizeObserver(() => schedule(sync.side));
  sync.observer.observe(preview);
  const rendered = preview.querySelector(".markdown-rendered-html");
  if (rendered) sync.observer.observe(rendered);
  sync.observer.observe(sync.source);
  sync.observer.observe(view.contentDOM);
  sync.source.addEventListener("scroll", sync.onSourceScroll, { passive: true });
  preview.addEventListener("scroll", sync.onPreviewScroll, { passive: true });
  scrollSyncs.set(hostId, sync);
  schedule("source");
  return { ok: true };
}

function activeBridge() {
  return controller?.bridgeId ? document.getElementById(controller.bridgeId) : null;
}

function emitChange(origin, furnitureChanged = false) {
  if (!controller) return;
  const markdown = controller.state.doc.toString();
  const selection = controller.state.selection.main;
  const envelope = {
    document_revision: controller.documentRevision,
    edit_revision: controller.editRevision,
    origin,
    ...(furnitureChanged ? { page_furniture: controller.state.field(pageFurnitureField) } : {}),
    markdown,
    selection: { anchor: selection.anchor, head: selection.head },
  };
  const payload = JSON.stringify(envelope);
  const bridge = activeBridge();
  if (bridge && bridge.value !== payload) {
    bridge.value = payload;
    bridge.dispatchEvent(new Event("input", { bubbles: true }));
  }
  window.dispatchEvent(new CustomEvent("infinite-markdown-change", {
    detail: envelope
  }));
}

function extensions() {
  return [
    lineNumbers(),
    highlightActiveLineGutter(),
    historySlot.of(historyOptions()),
    richSnapshotField,
    sourceChanges(typeof window === 'undefined' ? globalThis : window),
    pageFurnitureField,
    invertedEffects.of(transaction => transaction.effects.some(effect => effect.is(pageFurnitureEffect))
      ? [pageFurnitureEffect.of(transaction.startState.field(pageFurnitureField))] : []),
    invertedEffects.of((transaction) => transaction.docChanged
      ? [richSnapshotEffect.of(transaction.startState.field(richSnapshotField))]
      : []),
    drawSelection(),
    indentOnInput(),
    bracketMatching(),
    highlightActiveLine(),
    syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
    sourceLanguage.of([]),
    EditorView.domEventHandlers({
      drop(event) {
        if (!handleLocalFileDrop(event)) return false;
        event.preventDefault();
        return true;
      },
      mousedown(event) {
        if (event.button !== 0 || !event.ctrlKey || event.metaKey) return false;
        event.preventDefault();
        return true;
      },
      paste(event, view) {
        if (!clipboardMayContainImage(event.clipboardData)) return false;
        event.preventDefault();
        const selection = view.state.selection.main;
        requestClipboardImage((path) => {
          if (!path || !controller) return;
          const markdown = `![粘贴的图片](${path})`;
          const transaction = controller.state.update({
            changes: { from: selection.from, to: selection.to, insert: markdown },
            selection: { anchor: selection.from + markdown.length },
            userEvent: "input.paste",
          });
          applyTransactions([transaction], "source", view);
          view.update([transaction]);
          view.focus();
        });
        return true;
      }
    }),
    keymap.of([
      { key: "Mod-k", run: () => sourceCommand("link").opened === true },
      { key: "Mod-Shift-k", run: () => sourceCommand("unlink").changed === true },
      indentWithTab, ...defaultKeymap, ...historyKeymap,
    ]),
    EditorView.lineWrapping,
    EditorView.theme({
      "&": { height: "100%", backgroundColor: "#f8fafc", color: "#0f172a" },
      ".cm-scroller": {
        overflow: "auto",
        fontFamily: 'Consolas, "Cascadia Mono", "JetBrains Mono", monospace',
        fontSize: "14px",
        lineHeight: "24px"
      },
      ".cm-content": { padding: "12px 0", caretColor: "#0f172a" },
      ".cm-line": { padding: "0 16px" },
      ".cm-gutters": {
        backgroundColor: "#f1f5f9",
        color: "#94a3b8",
        borderRight: "1px solid #e2e8f0"
      },
      ".cm-activeLine": { backgroundColor: "rgba(219, 234, 254, 0.35)" },
      ".cm-activeLineGutter": { backgroundColor: "#e2e8f0", color: "#475569" },
      ".cm-selectionBackground, &.cm-focused .cm-selectionBackground": {
        backgroundColor: "#bfdbfe"
      },
      "&.cm-focused": { outline: "none" }
    })
  ];
}

function createState(value, furniture) {
  const config = extensions();
  if (furniture) config.push(pageFurnitureField.init(() => furniture));
  return EditorState.create({ doc: value, extensions: config });
}

function updateAttachedViews(transactions, sourceView = null) {
  for (const entry of views.values()) {
    if (entry.view === sourceView || !entry.view.dom.isConnected) continue;
    entry.view.update(transactions);
  }
}

function updateSourceFontToolbar() {
  if (documentScheduler().scope?.mode !== "source") return;
  const { from, to } = controller.state.selection.main;
  const names = { StrongEmphasis: "bold", Emphasis: "italic", Strikethrough: "strike",
    InlineCode: "inline_code", Blockquote: "quote", OrderedList: "ordered_list",
    BulletList: "unordered_list", Task: "task_list", FencedCode: "code_block" };
  const marks = new Set();
  let style = "paragraph";
  for (let node = syntaxTree(controller.state).resolveInner(from, 1); node; node = node.parent) {
    if (node.to < to) continue;
    if (names[node.name]) marks.add(names[node.name]);
    if (/^(ATX|Setext)Heading[1-6]$/.test(node.name)) style = "heading" + node.name.at(-1);
  }
  publishFormat(document, marks, style);
  for (const control of document.querySelectorAll("[data-font-control]")) {
    control.disabled = false;
    if (document.activeElement !== control) {
      control.value = "";
      control.placeholder = "选区格式";
    }
  }
}

function applyTransactions(transactions, origin = "transaction", sourceView = null) {
  if (!controller || transactions.length === 0) {
    return { changed: false, revision: controller?.editRevision ?? null };
  }
  let expected = controller.state;
  for (const transaction of transactions) {
    if (transaction.startState !== expected) {
      throw new RangeError("Markdown transaction 不是从当前文档状态创建的");
    }
    expected = transaction.state;
  }

  const furnitureChanged = transactions.some(transaction => transaction.effects.some(effect => effect.is(pageFurnitureEffect)));
  const changed = furnitureChanged || transactions.some((transaction) => transaction.docChanged);
  if (transactions.some(transaction => transaction.docChanged)) {
    sourceLinkDialog?.close(false);
    sourceLinkDialog = null;
  }
  if (changed) {
    for (const tr of transactions) controller.journal.record(tr, origin);
    checkpoint();
  }
  controller.state = expected;
  if (changed) {
    controller.editRevision += 1;
    const changes = documentChanges(typeof window === 'undefined' ? globalThis : window);
    if (changes.records.size) {
      let mapping = transactions[0].changes; for (const transaction of transactions.slice(1)) mapping = mapping.compose(transaction.changes);
      changes.sync({ documentRevision: controller.documentRevision, editRevision: controller.editRevision, markdown: expected.doc.toString() }, mapping);
    }
    controller.lastOrigin = origin;
    documentScheduler().commitEdit(controller.editRevision, !origin.startsWith('wysiwyg'));
  }
  updateAttachedViews(transactions, sourceView);
  if (transactions.some((transaction) => transaction.selection || transaction.docChanged)) {
    scheduleSelectionStatus();
    updateSourceFontToolbar();
  }
  if (furnitureChanged) publishPageFurniture(controller.state.field(pageFurnitureField));
  if (changed) emitChange(origin, furnitureChanged);
  return { changed, revision: controller.editRevision };
}

function loadHistory(session, shell) {
  const initial = session.state;
  session.journal = new DocumentHistory(initial, pageFurnitureField, richSnapshotField, richSnapshotEffect);
  const raw = shell?.dataset.documentHistory || shell?.querySelector('#document-history-seed')?.dataset.history;
  if (!raw) return;
  let data;
  try {
    data = JSON.parse(raw);
    if (data.saved) {
      session.state = session.journal.load(data.saved, initial, createState, pageFurnitureEffect);
    }
  } catch {
    session.state = initial;
    session.journal = new DocumentHistory(initial, pageFurnitureField, richSnapshotField, richSnapshotEffect);
    sendHistory('error');
  }
  for (const [index, raw] of (data?.drafts ?? []).entries()) {
    try {
      const draft = new DocumentHistory(initial, pageFurnitureField, richSnapshotField, richSnapshotEffect);
      draft.load(raw, initial, createState, pageFurnitureEffect, true);
      const { doc, furniture } = draft.snapshot(draft.detached);
      if (!doc.eq(initial.doc) || JSON.stringify(furniture) !== JSON.stringify(initial.field(pageFurnitureField))) {
        const journal = session.journal, id = journal.next++;
        journal.nodes.set(id, { id, time: draft.nodes.get(draft.detached).time, name: '未保存的草稿',
          body: doc.toString(), after: draft.nodes.get(draft.detached).after, furniture });
        (journal.recoveries ??= new Map()).set(id, index);
        journal.recovery ??= id;
      }
    } catch { sendHistory('error'); }
  }
}

function sendHistory(action, session = controller, index) {
  const bridge = globalThis.document?.getElementById?.('document-history-bridge');
  if (!bridge || !session) return;
  bridge.value = JSON.stringify({ action, index, revision: session.documentRevision, edit: session.editRevision,
    data: ['checkpoint', 'portable'].includes(action) ? session.journal.encode(session.state) : '' });
  bridge.dispatchEvent(new Event('input', { bubbles: true }));
  bridge.value = '';
}

function checkpoint() {
  const session = controller;
  if (!session || session.timer || !globalThis.document?.getElementById?.('document-history-bridge')) return;
  session.timer = setTimeout(() => {
    session.timer = null;
    if (controller === session) sendHistory('checkpoint');
  }, 1500);
}

function isolate(session) {
  const tr = session.state.update({ annotations: isolateHistory.of('after') });
  if (session === controller) applyTransactions([tr], 'history-boundary');
  else session.state = tr.state;
}

function openHistory() {
  const session = controller;
  const shell = document.querySelector('.word-shell');
  if (!session || shell?.dataset.memberSelected === 'true' || documentScheduler().transition
    || (shell && Number(shell.dataset.documentRevision) !== session.documentRevision)) return;
  const prepared = documentScheduler().scope?.hooks.prepare?.();
  if (prepared && (!prepared.ok || prepared.deferred)) return;
  isolate(session);
  const current = session.state.doc.toString();
  const revision = session.editRevision;
  const history = session.journal;
  historyDialog({ current, history, persist: () => sendHistory('checkpoint'),
    portable: document.getElementById('document-history-bridge') ? () => sendHistory('portable') : null,
    clear() {
      if (controller !== session) return;
      clearTimeout(session.timer);
      session.timer = null;
      // Removing and reinstalling the extension clears both live branches.
      for (const ext of [[], historyOptions()]) {
        const tr = session.state.update({ effects: historySlot.reconfigure(ext) });
        session.state = tr.state;
        updateAttachedViews([tr]);
      }
      session.journal = new DocumentHistory(session.state, pageFurnitureField, richSnapshotField, richSnapshotEffect);
      sendHistory('clear');
    },
    restore(body, furniture, selection, id) {
      if (controller !== session || revision !== session.editRevision) return false;
      const changes = minimalTextChange(current, body);
      const effects = furniture && JSON.stringify(furniture) !== JSON.stringify(session.state.field(pageFurnitureField))
        ? [pageFurnitureEffect.of(furniture)] : [];
      if (!changes && !effects.length) return true;
      const project = changes && documentScheduler().scope?.hooks.preparePlugin?.(body);
      const tr = session.state.update({ changes: changes ?? [], effects,
        ...(selection ? { selection: EditorSelection.fromJSON(selection) } : {}),
        annotations: isolateHistory.of('full') });
      if (history.recoveries?.has(id)) sendHistory('resources', session, history.recoveries.get(id));
      applyTransactions([tr], 'history');
      if (project) project(window.InfiniteMarkdownEditor.getSnapshot());
      return true;
    }
  });
}

function initialize(value, documentRevision, bridgeId, editRevision = 0) {
  if (controller && documentRevision < controller.documentRevision) {
    return { ok: true, reset: false, staleDocument: true };
  }

  if (!controller || controller.documentRevision < documentRevision) {
    const shell = globalThis.document?.querySelector?.(".word-shell[data-document-tab]");
    if (shell && Number(shell.dataset.documentRevision) !== documentRevision) {
      return { ok: true, reset: false, staleDocument: true };
    }
    const tab = shell?.dataset.documentTab;
    document.querySelector?.('dialog.document-history')?.close();
    clearTimeout(controller?.timer);
    if (controller) controller.timer = null;
    if (controller?.tab && shell?.querySelector(`[data-tab-id="${controller.tab}"]`)) {
      parkedEditors.set(controller.tab, controller);
    }
    const parked = parkedEditors.get(tab);
    parkedEditors.delete(tab);
    const restored = parked?.state.doc.toString() === value ? parked : null;
    // A new mount generation starts its own edit counter, including when
    // restoring undo history. Preview and plugin snapshots use that counter.
    documentScheduler().reset(documentRevision, editRevision);
    sourceLinkDialog?.close(false);
    sourceLinkDialog = null;
    for (const hostId of scrollSyncs.keys()) disconnectScrollSync(hostId);
    for (const entry of views.values()) {
      entry.cancelScrollRestore?.();
      entry.view.destroy();
    }
    views.clear();
    controller = {
      tab,
      state: restored?.state ?? createState(value),
      documentRevision,
      editRevision,
      bridgeId: bridgeId ?? null,
      scrollProgress: restored?.scrollProgress ?? null,
      scrollAnchor: restored?.scrollAnchor ?? null,
      lastOrigin: "initialize"
    };
    if (restored) controller.journal = restored.journal;
    else loadHistory(controller, shell);
    documentChanges(typeof window === 'undefined' ? globalThis : window).sync({ documentRevision, editRevision, markdown: value });
    return { ok: true, reset: true, revision: editRevision };
  }

  // Within one document session, the transaction state is authoritative.
  // Rust/Dioxus sends full Markdown snapshots back asynchronously; accepting a
  // mismatching snapshot here can roll the controller back and truncate its
  // undo history. Real external document replacement must increment
  // documentRevision and take the reset branch above.
  return {
    ok: true,
    reset: false,
    revision: controller.editRevision,
    ignoredSnapshot: controller.state.doc.toString() !== value
  };
}

function commandTarget(origin) {
  return {
    get state() {
      return controller.state;
    },
    dispatch(transaction) {
      applyTransactions([transaction], origin);
    }
  };
}

function historyCommand(command, origin) {
  if (!controller) return false;
  return command(commandTarget(origin));
}

function applySourceTransaction(spec) {
  if (!controller) return { ok: false, changed: false, error: "Markdown 文档控制器尚未初始化" };
  const transaction = controller.state.update({
    ...spec,
    annotations: isolateHistory.of("full")
  });
  return { ok: true, ...applyTransactions([transaction], "source-command") };
}

function toggleInlineMark(open, close = open) {
  if (!controller) return { ok: false, changed: false, error: "Markdown 文档控制器尚未初始化" };
  const { from, to } = controller.state.selection.main;
  const doc = controller.state.doc;
  const firstLine = doc.lineAt(from);
  const lastLine = doc.lineAt(to);
  if (firstLine.number !== lastLine.number) {
    const changes = [];
    let mappedFrom = null;
    let mappedTo = null;
    let delta = 0;
    for (let number = firstLine.number; number <= lastLine.number; number += 1) {
      const line = doc.line(number);
      const structuralPrefix = /^(?:\s*(?:>\s*)?)(?:(?:[-+*]|\d+[.)])\s+)?/.exec(line.text)[0].length;
      const start = Math.max(from, line.from + structuralPrefix);
      const end = Math.min(to, line.to);
      if (start >= end) continue;
      const openerFrom = start >= open.length
        && doc.sliceString(start - open.length, start) === open
          ? start - open.length
          : doc.sliceString(start, start + open.length) === open
            ? start
            : null;
      const closerFrom = doc.sliceString(end, end + close.length) === close
        ? end
        : end >= close.length && doc.sliceString(end - close.length, end) === close
          ? end - close.length
          : null;
      const surrounded = openerFrom !== null
        && closerFrom !== null
        && openerFrom + open.length <= closerFrom;
      if (surrounded) {
        const contentFromBefore = openerFrom + open.length;
        const contentToBefore = closerFrom;
        changes.push(
          { from: openerFrom, to: contentFromBefore, insert: "" },
          { from: closerFrom, to: closerFrom + close.length, insert: "" },
        );
        const contentFrom = openerFrom + delta;
        const contentTo = contentToBefore + delta - open.length;
        mappedFrom ??= contentFrom;
        mappedTo = contentTo;
        delta -= open.length + close.length;
      } else {
        changes.push({ from: start, insert: open }, { from: end, insert: close });
        const contentFrom = start + delta + open.length;
        const contentTo = end + delta + open.length;
        mappedFrom ??= contentFrom;
        mappedTo = contentTo;
        delta += open.length + close.length;
      }
    }
    return changes.length > 0
      ? applySourceTransaction({
          changes,
          // Keep the selection on the original text. CodeMirror's default
          // boundary association otherwise includes inserted delimiters, so a
          // second toolbar click sees `****text****` and keeps stacking stars.
          selection: EditorSelection.range(
            controller.state.selection.main.anchor <= controller.state.selection.main.head
              ? mappedFrom
              : mappedTo,
            controller.state.selection.main.anchor <= controller.state.selection.main.head
              ? mappedTo
              : mappedFrom,
          ),
        })
      : { ok: true, changed: false, revision: controller.editRevision };
  }
  let hasSurroundingMark = from >= open.length
    && doc.sliceString(from - open.length, from) === open
    && doc.sliceString(to, to + close.length) === close;
  if (open === "*" && hasSurroundingMark) {
    let before = 0;
    let after = 0;
    while (from - before - 1 >= 0 && doc.sliceString(from - before - 1, from - before) === "*") before += 1;
    while (to + after < doc.length && doc.sliceString(to + after, to + after + 1) === "*") after += 1;
    hasSurroundingMark = before % 2 === 1 && after % 2 === 1;
  }
  if (hasSurroundingMark) {
    return applySourceTransaction({
      changes: [
        { from: from - open.length, to: from, insert: "" },
        { from: to, to: to + close.length, insert: "" }
      ],
      selection: EditorSelection.range(from - open.length, to - open.length)
    });
  }
  return applySourceTransaction({
    changes: [
      { from, insert: open },
      { from: to, insert: close }
    ],
    selection: EditorSelection.range(from + open.length, to + open.length)
  });
}

function selectedLines() {
  const selection = controller.state.selection.main;
  const first = controller.state.doc.lineAt(selection.from);
  let last = controller.state.doc.lineAt(selection.to);
  if (!selection.empty && selection.to === last.from && last.number > first.number) {
    last = controller.state.doc.line(last.number - 1);
  }
  const lines = [];
  for (let number = first.number; number <= last.number; number += 1) {
    lines.push(controller.state.doc.line(number));
  }
  return lines;
}

function toggleLinePrefix(kind) {
  if (!controller) return { ok: false, changed: false, error: "Markdown 文档控制器尚未初始化" };
  const lines = selectedLines();
  const patterns = {
    quote: /^(\s*)>\s?/,
    unordered_list: /^(\s*)[-+*]\s+/,
    ordered_list: /^(\s*)\d+[.)]\s+/,
    task_list: /^(\s*)[-+*]\s+\[[ xX]\]\s+/,
  };
  const prefixes = { quote: "> ", unordered_list: "- ", ordered_list: "1. ", task_list: "- [ ] " };
  const pattern = patterns[kind];
  const anyListPattern = /^(\s*)(?:(?:[-+*])|(?:\d+[.)]))\s+(?:\[[ xX]\]\s+)?/;
  const remove = lines.filter((line) => line.text.trim()).every((line) => pattern.test(line.text));
  const changes = lines.map((line, index) => {
    if (!remove) {
      const prefix = kind === "ordered_list" ? `${index + 1}. ` : prefixes[kind];
      const existing = kind === "quote" ? null : anyListPattern.exec(line.text);
      return existing
        ? {
            from: line.from + existing[1].length,
            to: line.from + existing[0].length,
            insert: prefix,
          }
        : { from: line.from, insert: prefix };
    }
    const match = pattern.exec(line.text);
    return match
      ? { from: line.from + match[1].length, to: line.from + match[0].length, insert: "" }
      : { from: line.from, to: line.from, insert: "" };
  });
  return applySourceTransaction({ changes });
}

function setHeading(level) {
  if (!controller) return { ok: false, changed: false, error: "Markdown 文档控制器尚未初始化" };
  const lines = selectedLines();
  const heading = /^(\s*)(#{1,6})\s+/;
  const remove = level > 0 && lines.every(line => heading.exec(line.text)?.[2].length === level);
  return applySourceTransaction({ changes: lines.map(line => {
    const match = heading.exec(line.text);
    const prefix = level === 0 || remove ? "" : `${"#".repeat(level)} `;
    return {
      from: line.from + (match?.[1].length ?? 0),
      to: line.from + (match?.[0].length ?? 0),
      insert: prefix,
    };
  }) });
}

function toggleCodeBlock() {
  if (!controller) return { ok: false, changed: false, error: "Markdown 文档控制器尚未初始化" };
  const lines = selectedLines();
  const first = lines[0];
  const last = lines.at(-1);
  const before = first.number > 1 ? controller.state.doc.line(first.number - 1) : null;
  const after = last.number < controller.state.doc.lines ? controller.state.doc.line(last.number + 1) : null;
  if (before?.text.trim() === "```" && after?.text.trim() === "```") {
    return applySourceTransaction({ changes: [
      { from: before.from, to: first.from, insert: "" },
      { from: after.from - 1, to: after.to, insert: "" },
    ] });
  }
  return applySourceTransaction({ changes: [
    { from: first.from, insert: "```\n" },
    { from: last.to, insert: "\n```" },
  ] });
}

function insertMarkdownBlock(content) {
  if (!controller) return { ok: false, changed: false, error: "Markdown 文档控制器尚未初始化" };
  const line = controller.state.doc.lineAt(controller.state.selection.main.from);
  const before = line.from === 0 ? "" : "\n";
  return applySourceTransaction({ changes: {
    from: line.from, insert: `${before}${content}\n\n`,
  } });
}

// Markdown treats blank lines inside these wrappers as block boundaries.
// When inserting another wrapper, advance past the enclosing one.
function enclosingPaperBlockEnd(doc, block) {
  const candidate = node => node.name === "HTMLBlock" || node.name === "Paragraph";
  const openingTag = node => {
    if (!candidate(node)) return null;
    const prefix = doc.sliceString(node.from, Math.min(node.from + 9, node.to));
    if (prefix === "<authors>") return "authors";
    if (prefix.startsWith("<author>")) return "author";
    return prefix === "<abstract" ? "abstract" : null;
  };
  const ending = node => candidate(node) ? doc.lineAt(node.to).text.trimEnd() : "";
  let first = block;
  let tag;
  while (first && !(tag = openingTag(first))) {
    if (first !== block && /<\/(?:abstract|authors?)>$/u.test(ending(first))) return null;
    first = first.prevSibling;
  }
  if (!first) return null;
  const close = "</" + tag + ">";
  for (let end = block; end; end = end.nextSibling) {
    if (end !== first && openingTag(end)) return null;
    if (ending(end).endsWith(close)) {
      return parsePaperBlock(doc.sliceString(first.from, end.to))?.tag === tag ? end.to : null;
    }
  }
  return null;
}

function insertMarkdownPaperBlock(authors = null) {
  if (!controller) return { ok: false, changed: false, error: "Markdown 文档控制器尚未初始化" };
  const { state } = controller;
  const { doc } = state;
  const position = state.selection.main.to;
  let block = syntaxTree(state).resolve(position, -1);
  while (block.parent?.parent) block = block.parent;
  const end = block.parent ? enclosingPaperBlockEnd(doc, block) ?? block.to : position;
  const line = doc.lineAt(end);
  const from = line.to;
  const before = doc.length && line.text.trim() ? "\n\n" : from ? "\n" : "";
  const placeholder = '<abstract title="">';
  const markup = authors ? authorsMarkdown(authors) : placeholder + "\n\n</abstract>";
  const insert = before + markup + (from < doc.length ? "\n" : "");
  return applySourceTransaction({
    changes: { from, insert },
    selection: { anchor: from + before.length + (authors ? markup.length : placeholder.length - 2) },
  });
}

function insertMarkdownAuthors() {
  if (!controller) return { ok: false, changed: false, error: "Markdown 文档控制器尚未初始化" };
  const session = controller;
  const original = controller.state.doc;
  const sourceView = views.values().next().value?.view;
  openAuthorsDialog({
    onSave(data) {
      if (controller !== session || controller.state.doc !== original) return false;
      return insertMarkdownPaperBlock(data).ok;
    },
    onClose: () => { if (controller === session && sourceView?.dom.isConnected) sourceView.focus(); },
  });
  return { ok: true, changed: false, opened: true };
}

function insertMarkdownTable(rows, columns, header = true) {
  if (!controller) return { ok: false, changed: false, error: "Markdown 文档控制器尚未初始化" };
  const line = controller.state.doc.lineAt(controller.state.selection.main.from);
  const before = line.from === 0 ? "" : "\n";
  const markdown = tableMarkdown(rows, columns, header);
  const anchor = line.from + before.length + 2;
  return applySourceTransaction({
    changes: { from: line.from, insert: `${before}${markdown}\n\n` },
    selection: {
      anchor,
      head: anchor + (header ? 3 : 0),
    },
  });
}

function insertMarkdownImage() {
  if (!controller) return { ok: false, changed: false, error: "Markdown 文档控制器尚未初始化" };
  const href = window.prompt("图片地址")?.trim();
  if (!href) return { ok: true, changed: false, revision: controller.editRevision };
  const { from, to } = controller.state.selection.main;
  const text = controller.state.doc.sliceString(from, to) || "图片";
  return applySourceTransaction({ changes: {
    from, to, insert: markdownImage(text, href),
  } });
}

function editMarkdownLink(remove = false) {
  if (!controller) return { ok: false, changed: false, error: "Markdown 文档控制器尚未初始化" };
  if ([...views.values()].some(entry => entry.view.composing)) return { ok: true, changed: false, opened: false };
  const session = controller;
  const originalDoc = controller.state.doc;
  const target = sourceLinkContext(originalDoc.toString(), controller.state.selection.main);
  const sourceView = [...views.values()].find(entry => entry.view.hasFocus)?.view ?? views.values().next().value?.view;
  const focus = () => { if (controller === session && sourceView?.dom.isConnected) sourceView.focus(); };
  const unlink = () => {
    if (controller !== session || controller.state.doc !== originalDoc) return false;
    const changes = target.links.flatMap(link => [
      { from: link.from, to: link.textFrom, insert: "" },
      { from: link.textTo, to: link.to, insert: "" },
    ]);
    if (!changes.length) return { ok: true, changed: false, revision: controller.editRevision };
    sourceLinkDialog = null;
    return applySourceTransaction({ changes });
  };
  if (remove) return unlink();
  sourceLinkDialog = openLinkDialog({
    text: target.text, href: target.href, hasLink: target.links.length > 0, sourceMode: true,
    onSave: value => {
      if (controller !== session || controller.state.doc !== originalDoc) return false;
      const insert = markdownLink(value.text, value.href, target.rawTitle);
      sourceLinkDialog = null;
      applySourceTransaction({ changes: { from: target.from, to: target.to, insert },
        selection: { anchor: target.from + insert.length } });
      return true;
    },
    onRemove: unlink,
    onClose: () => { sourceLinkDialog = null; focus(); },
  });
  return { ok: true, changed: false, opened: true, revision: controller.editRevision };
}

function sourceCommand(name) {
  if (name === 'table_picker') {
    const session = controller;
    const sourceView = [...views.values()].find(entry => entry.view.hasFocus)?.view ?? views.values().next().value?.view;
    openTablePicker({ onInsert: (rows, columns, header) => { if (controller === session) insertMarkdownTable(rows, columns, header); }, onClose: () => { if (controller === session) sourceView?.focus(); } });
    return { ok: true, changed: false, opened: true };
  }
  const format = fontCommand(name);
  if (format) return toggleInlineMark(fontSpan(format.type, format.value), "</span>");
  if (name === "undo" || name === "redo") {
    const changed = historyCommand(name === "undo" ? undo : redo, name);
    return { ok: true, changed, revision: controller?.editRevision ?? null };
  }
  if (name === "bold") return toggleInlineMark("**");
  if (name === "italic") return toggleInlineMark("*");
  if (name === "strike") return toggleInlineMark("~~");
  if (name === "inline_code") return toggleInlineMark("`");
  if (name === "quote" || name === "unordered_list" || name === "ordered_list" || name === "task_list") {
    return toggleLinePrefix(name);
  }
  if (/^heading[1-6]$/.test(name)) return setHeading(Number(name.at(-1)));
  if (name === "paragraph") return setHeading(0);
  if (name === "code_block") return toggleCodeBlock();
  if (name === "horizontal_rule") return insertMarkdownBlock("---");
  if (name === "table" || name.startsWith("table:")) {
    const dimensions = tableDimensions(name);
    return dimensions
      ? insertMarkdownTable(dimensions.rows, dimensions.columns)
      : { ok: false, changed: false, error: "表格尺寸无效" };
  }
  if (name === "abstract") return insertMarkdownPaperBlock();
  if (name === "authors") return insertMarkdownAuthors();
  if (name === "page_break") return insertMarkdownBlock("<!-- infinite-editor:page-break -->");
  if (name === "hard_break") {
    if (!controller) return { ok: false, changed: false, error: "Markdown 文档控制器尚未初始化" };
    return applySourceTransaction({ changes: { from: controller.state.selection.main.from, insert: "  " + controller.state.lineBreak } });
  }
  if (name === "link") return editMarkdownLink();
  if (name === "unlink") return editMarkdownLink(true);
  if (name === "image") return insertMarkdownImage();
  return { ok: false, changed: false, error: `源码模式暂不支持命令：${name}` };
}

function transactionSpec(changes, userEvent, isolate) {
  return {
    changes,
    ...(userEvent ? { userEvent } : {}),
    ...(isolate ? { annotations: isolateHistory.of("full") } : {})
  };
}

window.InfiniteMarkdownEditor = {
  openHistory,
  historySaved(tab, head) {
    const session = String(tab) === controller?.tab ? controller : parkedEditors.get(String(tab));
    const node = session?.journal.nodes.get(head);
    if (node) node.saved = true;
  },
  flushHistory(revision) {
    if (controller?.documentRevision !== revision || !controller.timer) return;
    clearTimeout(controller.timer);
    controller.timer = null;
    sendHistory('checkpoint');
  },
  captureHistory(tab, saved = true) {
    const session = String(tab) === controller?.tab || tab == null ? controller : parkedEditors.get(String(tab));
    if (!session) return null;
    if (saved) isolate(session);
    return { head: session.journal.head, data: session.journal.encode(session.state, saved), markdown: session.state.doc.toString() };
  },
  // A plugin batch is validated against the live document and committed as one
  // isolated history event. Never reset the document to apply AI output.
  applyPluginEdits(expected, edits) {
    if (!controller || documentScheduler().transition) return { ok: false, error: "编辑器正在切换" };
    const prepared = documentScheduler().scope?.hooks.prepare?.();
    if (!prepared?.ok) return { ok: false, error: "请完成输入并等待编辑器就绪" };
    if (expected.documentRevision !== controller.documentRevision || expected.editRevision !== controller.editRevision
      || expected.markdown !== controller.state.doc.toString()) return { ok: false, error: "文档已改变，请重新生成修改" };
    if (!Array.isArray(edits) || !edits.length || edits.length > 32) return { ok: false, error: "无效修改" };
    let end = -1;
    for (const edit of edits) {
      if (!Number.isInteger(edit.from) || !Number.isInteger(edit.to) || edit.from < 0
        || edit.to < edit.from || edit.to > controller.state.doc.length || edit.from <= end
        || typeof edit.insert !== 'string' || edit.insert.length > 100000) return { ok: false, error: "无效修改范围" };
      end = edit.to;
    }
    const transaction = controller.state.update({ changes: edits,
      annotations: [isolateHistory.of("full"), Transaction.userEvent.of("input.plugin")],
    });
    let project;
    try { project = documentScheduler().scope?.hooks.preparePlugin?.(transaction.state.doc.toString()); }
    catch { return { ok: false, error: "无法解析修改后的文档，未应用修改" }; }
    const result = applyTransactions([transaction], "plugin");
    if (result.changed) project?.(this.getSnapshot());
    return { ok: true, ...result };
  },
  findTextMatches, searchIndex,
  historyStatus() { return { undo: controller ? undoDepth(controller.state) > 0 : false, redo: controller ? redoDepth(controller.state) > 0 : false }; },
  replaceMatches(query, replacement, requested = 0, all = false) {
    if (!controller || [...views.values()].some(entry => entry.view.composing)) return { count: 0, deferred: true };
    const matches = findTextMatches(controller.state.doc.toString(), query);
    const selected = all ? matches : matches.slice(searchIndex(requested, matches.length), searchIndex(requested, matches.length) + 1);
    if (!selected.length) return { count: 0 };
    const transaction = controller.state.update({
      changes: selected.map(match => ({ ...match, insert: replacement })),
      annotations: [isolateHistory.of("full"), Transaction.userEvent.of("input.replace")],
    });
    applyTransactions([transaction], "source-command");
    return { count: selected.length };
  },
  search(query, requested = 0) {
    const matches = findTextMatches(controller?.state.doc.toString() ?? '', query);
    const index = searchIndex(requested, matches.length);
    const match = matches[index];
    if (match) {
      const transaction = controller.state.update({ selection: EditorSelection.range(match.from, match.to), effects: EditorView.scrollIntoView(match.from, { y: "center" }) });
      applyTransactions([transaction], "selection");
    }
    return { index, total: matches.length };
  },
  initialize,
  forgetTab(id) { parkedEditors.delete(String(id)); },
  navigateTo(hostId, offset) {
    const view = views.get(hostId)?.view;
    if (!view || view.composing) return false;
    const anchor = Math.max(0, Math.min(offset, view.state.doc.length));
    view.dispatch({ selection: { anchor }, effects: EditorView.scrollIntoView(anchor, { y: "center" }) });
    view.focus();
    return true;
  },
  clipboardMayContainImage,
  requestClipboardImage,
  completeClipboardImagePaste,

  mount(hostId, bridgeId, initialValue, documentRevision, previewId = null) {
    const host = document.getElementById(hostId);
    const bridge = document.getElementById(bridgeId);
    if (!host || !bridge) {
      return { ok: false, error: "找不到 Markdown 编辑器挂载节点" };
    }

    try {
      if (previewId) pendingScrollSyncs.set(hostId, previewId);
      const initialized = initialize(initialValue, documentRevision, bridgeId);
      if (initialized.staleDocument) return initialized;
      const existing = views.get(hostId);
      if (existing?.view.dom.isConnected) {
        const previewId = pendingScrollSyncs.get(hostId);
        if (previewId) connectScrollSync(hostId, previewId);
        return { ok: true };
      }
      if (existing) {
        this.detach(hostId);
      }

      const languageStarted = performance.now();
      // The shared history exists in rich mode too; parsing a second Markdown
      // syntax tree there wastes CPU and blocks opening long single lines.
      if (!sourceLanguage.get(controller.state)?.length) {
        applyTransactions([controller.state.update({ effects: sourceLanguage.reconfigure([
          markdown({ extensions: [GFM, gridTableMarkdown] }),
          sourceTableFormat(readDocument => window.InfiniteWysiwygEditor?.createPipeTableConverter?.(readDocument)),
        ]) })], "source-language");
      }
      const languageMs = performance.now() - languageStarted;
      const viewStarted = performance.now();
      const scope = documentScheduler().attach('source', host, {
        prepare: () => window.InfiniteMarkdownEditor.prepareModeSwitch(hostId),
        detach: () => window.InfiniteMarkdownEditor.detach(hostId),
      });
      const view = new EditorView({
        state: controller.state,
        parent: host,
        ...(controller.scrollProgress === null ? {
          scrollTo: EditorView.scrollIntoView(controller.state.selection.main.head, { y: "nearest" }),
        } : {}),
        dispatchTransactions(transactions, sourceView) {
          applyTransactions(transactions, "source", sourceView);
          sourceView.update(transactions);
        }
      });
      const scrollAnchor = controller.scrollAnchor;
      views.set(hostId, {
        view,
        scope,
        cancelScrollRestore: restoreScrollProgress(view.scrollDOM, controller.scrollProgress,
          () => true, () => sourceAnchorScrollTop(view, scrollAnchor), scope),
      });
      documentScheduler().completeMount(scope);
      scheduleSelectionStatus();
      updateSourceFontToolbar();
      const viewMs = performance.now() - viewStarted;
      const pendingPreviewId = pendingScrollSyncs.get(hostId);
      if (pendingPreviewId) connectScrollSync(hostId, pendingPreviewId);
      return { ok: true, mountMetrics: { languageMs, viewMs } };
    } catch (error) {
      return { ok: false, error: String(error) };
    }
  },

  setValue(hostId, value, documentRevision) {
    try {
      return initialize(value, documentRevision, controller?.bridgeId ?? null);
    } catch (error) {
      return { ok: false, error: String(error) };
    }
  },

  replaceAll(
    value,
    origin = "wysiwyg-input",
    userEvent = "input.type",
    isolate = false,
    selection = null,
    richSnapshot = null,
  ) {
    if (!controller) return { ok: false, error: "Markdown 文档控制器尚未初始化" };
    const change = minimalTextChange(controller.state.doc.toString(), value);
    if (!change) {
      return { ok: true, changed: false, revision: controller.editRevision };
    }
    const boundedSelection = selection
      ? {
          anchor: clamp(selection.anchor, 0, value.length),
          head: clamp(selection.head ?? selection.anchor, 0, value.length),
        }
      : null;
    const transaction = controller.state.update({
      ...transactionSpec(
        change,
        userEvent,
        isolate || origin === "wysiwyg-command",
      ),
      ...(boundedSelection ? { selection: boundedSelection } : {}),
      effects: richSnapshotEffect.of(richSnapshot),
    });
    return { ok: true, ...applyTransactions([transaction], origin) };
  },

  applyChange(
    from,
    to,
    insert,
    origin = "wysiwyg-input",
    userEvent = "input.type",
    isolate = false
  ) {
    if (!controller) return { ok: false, error: "Markdown 文档控制器尚未初始化" };
    if (from < 0 || to < from || to > controller.state.doc.length) {
      return { ok: false, error: "Markdown 修改范围无效" };
    }
    if (from === to && insert.length === 0) {
      return { ok: true, changed: false, revision: controller.editRevision };
    }
    const transaction = controller.state.update({
      ...transactionSpec(
        { from, to, insert },
        userEvent,
        isolate || origin === "wysiwyg-command"
      ),
      selection: { anchor: from + insert.length },
    });
    return { ok: true, ...applyTransactions([transaction], origin) };
  },

  applyEdits(
    edits,
    origin = "wysiwyg-input",
    userEvent = "input.type",
    isolate = false
  ) {
    if (!controller) return { ok: false, error: "Markdown 文档控制器尚未初始化" };
    const changes = [...edits]
      .map(({ from, to, insert }) => ({ from, to, insert }))
      .sort((left, right) => left.from - right.from);
    if (changes.some((change, index) =>
      change.from < 0
      || change.to < change.from
      || change.to > controller.state.doc.length
      || (index > 0 && changes[index - 1].to > change.from)
    )) {
      return { ok: false, error: "Markdown 修改范围无效或相互重叠" };
    }
    if (changes.every((change) => change.from === change.to && change.insert.length === 0)) {
      return { ok: true, changed: false, revision: controller.editRevision };
    }
    const transaction = controller.state.update(transactionSpec(
      changes,
      userEvent,
      isolate || origin === "wysiwyg-command"
    ));
    return { ok: true, ...applyTransactions([transaction], origin) };
  },

  textInsertContext(revision, code) {
    if (!controller || controller.documentRevision !== revision || documentScheduler().transition) return null;
    const rich = !!document.querySelector("#infinite-prosemirror-host .ProseMirror");
    const bridge = window.InfiniteWysiwygEditor;
    const source = views.get("markdown-editor-host")?.view;
    if (!rich && (!source?.dom.isConnected || source.composing)) return null;
    const context = rich
      ? bridge.textInsertContext("infinite-prosemirror-host", code)
      : bridge.sourceInsertContext(controller.state.doc.toString(), controller.state.selection.main, code);
    if (context?.target) Object.assign(context.target, { revision, edit: controller.editRevision, rich });
    return context;
  },

  applyTextInsert(target, payload) {
    if (!controller || controller.documentRevision !== target.revision
      || controller.editRevision !== target.edit || documentScheduler().transition) return false;
    const rich = !!document.querySelector("#infinite-prosemirror-host .ProseMirror");
    if (rich !== target.rich) return false;
    const bridge = window.InfiniteWysiwygEditor;
    if (rich) return bridge.applyTextInsert("infinite-prosemirror-host", target, payload);
    const source = views.get("markdown-editor-host")?.view;
    const { from, to } = controller.state.selection.main;
    if (!source?.dom.isConnected || source.composing || from !== target.from || to !== target.to) return false;
    return applySourceTransaction(bridge.sourceInsertSpec(controller.state.doc.toString(), target, payload)).ok;
  },

  insertMedia(payload, revision) {
    if (!controller || controller.documentRevision !== revision || documentScheduler().transition) return false;
    const rich = document.querySelector("#infinite-prosemirror-host .ProseMirror");
    if (rich) return window.InfiniteWysiwygEditor?.insertMedia("infinite-prosemirror-host", payload)?.ok === true;
    const source = views.get("markdown-editor-host")?.view;
    if (!source?.dom.isConnected || source.composing) return false;
    const { from, to } = controller.state.selection.main;
    let insert;
    if (payload.src) {
      insert = markdownImage(payload.alt, payload.src);
    } else {
      insert = payload.block ? "\n\n$$\n" + payload.value + "\n$$\n\n" : "$" + payload.value + "$";
    }
    return applySourceTransaction({
      changes: { from, to, insert }, selection: { anchor: from + insert.length },
    }).ok;
  },

  insertText(hostId, value) {
    const view = views.get(hostId)?.view;
    const range = view?.state.selection.main ?? controller?.state.selection.main;
    if (!controller || !range) return { ok: false, error: "Markdown 编辑器尚未初始化" };
    const transaction = controller.state.update({
      changes: { from: range.from, to: range.to, insert: value },
      selection: { anchor: range.from + value.length },
      userEvent: "input.type"
    });
    applyTransactions([transaction], "source");
    return { ok: true, revision: controller.editRevision };
  },

  undo() {
    return historyCommand(undo, "undo");
  },

  redo() {
    return historyCommand(redo, "redo");
  },

  command(name) {
    return sourceCommand(name);
  },

  setSelection(hostId, anchor, head = anchor) {
    const view = views.get(hostId);
    if (!view) return { ok: false, error: "Markdown 编辑器尚未挂载" };
    view.view.dispatch({ selection: EditorSelection.range(anchor, head) });
    return { ok: true };
  },

  setDocumentSelection(anchor, head = anchor, richSnapshot = null) {
    if (!controller) return { ok: false, error: "Markdown 文档控制器尚未初始化" };
    const length = controller.state.doc.length;
    const transaction = controller.state.update({
      selection: EditorSelection.range(
        clamp(anchor, 0, length),
        clamp(head, 0, length),
      ),
      effects: richSnapshotEffect.of(richSnapshot),
      annotations: Transaction.addToHistory.of(false),
    });
    applyTransactions([transaction], "selection");
    return { ok: true };
  },

  syncPreview(hostId, previewId) {
    pendingScrollSyncs.set(hostId, previewId);
    return connectScrollSync(hostId, previewId);
  },

  setScrollProgress(documentRevision, progress, anchor = null) {
    if (!controller || controller.documentRevision !== documentRevision || !Number.isFinite(progress)) return false;
    controller.scrollProgress = clamp(progress, 0, 1);
    controller.scrollAnchor = anchor;
    return true;
  },

  getScheduler() { return documentScheduler(); },
  renderPreview(config) { return renderScheduledPreview(this, config); },

  beginModeSwitch(target) {
    if (!['source', 'wysiwyg'].includes(target)) return { ok: false, error: '未知编辑模式' };
    return documentScheduler().beginTransition(target);
  },

  requestModeSwitch(target) {
    const prepared = this.beginModeSwitch(target);
    return prepared?.ok && !prepared.unchanged ? this.commitModeSwitch(prepared.switch_id) : prepared;
  },

  commitModeSwitch(id) { return documentScheduler().commitTransition(id); },
  cancelModeSwitch(id) { return documentScheduler().cancelTransition(id); },
  schedulerStatus() { return documentScheduler().diagnostics(); },

  prepareModeSwitch(hostId) {
    const view = views.get(hostId)?.view;
    if (!view?.dom.isConnected) return { ok: false, error: "Markdown 编辑器尚未挂载" };
    if (view.composing) return { ok: false, deferred: true, reason: "composition" };
    views.get(hostId).cancelScrollRestore?.();
    this.setScrollProgress(controller.documentRevision, readScrollProgress(view.scrollDOM), sourceScrollAnchor(view));
    return {
      ok: true,
      document_revision: controller.documentRevision,
      edit_revision: controller.editRevision,
      markdown: controller.state.doc.toString(),
    };
  },

  openPageFurniture() {
    return openPageFurnitureDialog(this);
  },

  getPageFurniture() {
    return controller ? structuredClone(controller.state.field(pageFurnitureField)) : null;
  },

  setPageFurniture(value) {
    if (!controller) return { ok: false, error: "文档尚未准备好" };
    const next = structuredClone(value);
    if (JSON.stringify(next) === JSON.stringify(controller.state.field(pageFurnitureField))) {
      publishPageFurniture(next);
      return { ok: true, changed: false };
    }
    const transaction = controller.state.update({
      effects: pageFurnitureEffect.of(next), annotations: isolateHistory.of("full"),
    });
    return { ok: true, ...applyTransactions([transaction], "page-furniture") };
  },

  getValue() {
    return controller?.state.doc.toString() ?? null;
  },

  getRevision() {
    return controller?.editRevision ?? null;
  },

  getSnapshot() {
    if (!controller) return null;
    const selection = controller.state.selection.main;
    return {
      documentRevision: controller.documentRevision,
      editRevision: controller.editRevision,
      origin: controller.lastOrigin,
      markdown: controller.state.doc.toString(),
      selection: { anchor: selection.anchor, head: selection.head },
      richSnapshot: controller.state.field(richSnapshotField),
      scrollProgress: controller.scrollProgress,
      scrollAnchor: controller.scrollAnchor,
    };
  },

  detach(hostId) {
    closeTablePicker();
    sourceLinkDialog?.close(false);
    sourceLinkDialog = null;
    disconnectScrollSync(hostId);
    const entry = views.get(hostId);
    views.delete(hostId);
    entry?.scope?.dispose();
    entry?.cancelScrollRestore?.();
    if (entry) entry.view.destroy();
    pendingScrollSyncs.delete(hostId);
    if (controller && views.size === 0) {
      applyTransactions([controller.state.update({ effects: sourceLanguage.reconfigure([]) })], "source-language");
    }
    return { ok: true };
  },

  destroy(hostId) {
    this.detach(hostId);
    if (selectionStatusTimer) clearTimeout(selectionStatusTimer);
    selectionStatusTimer = null;
    controller = null;
    return { ok: true };
  }
};

window.dispatchEvent(new CustomEvent("infinite-markdown-editor-ready"));

if (typeof window !== 'undefined') {
  const changes = documentChanges(window);
  changes.onSnapshot = () => window.InfiniteMarkdownEditor.getSnapshot();
  changes.onApply = (snapshot, edits) => window.InfiniteMarkdownEditor.applyPluginEdits(snapshot, edits);
  installChangeSurface(window, changes);
  installShortcuts(window);
}
