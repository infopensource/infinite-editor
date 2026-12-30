import { installNoteInput, mountNoteEditor } from "./note_input.js";
import { defaultNoteKind } from "../notes.js";
import { normalizeResourcePath } from "../resource_path.js";
import { findTextMatches, searchIndex } from "../text_search.js";
import { richInsertContext, richInsertTransaction, sourceInsertContext, sourceInsertSpec } from "./text_insert.js";
import { TextSelection } from "prosemirror-state";
import { installDocumentZoom } from '../document_zoom.js';
import { createPipeTableConverter } from './markdown/table_source.js';
import { flushNativeSelection, scrollSelectionIntoView } from './plugins/selection.js';

if (typeof window !== 'undefined') installDocumentZoom(window);

import {
  WYSIWYG_BRIDGE_VERSION,
  WysiwygBridgeSession,
} from "./bridge/session.js";

export { WYSIWYG_BRIDGE_VERSION, WysiwygBridgeSession };

function collectVisibleMatches(editor, query) {
  const matches = [];
  editor.state.doc.descendants((node, pos) => {
    if (node.isBlock && editor.view.nodeDOM(pos)?.hasAttribute?.("data-note-source-hidden")) {
      return false;
    }
    if (!node.isTextblock) return;
    matches.push(...findTextMatches(node.textBetween(0, node.content.size, "", "\ufffc"), query, pos + 1));
    return false;
  });
  return matches;
}

export function installWysiwygBridge(target = window) {
  const sessions = new Map();
  target.InfiniteWysiwygEditor = Object.freeze({
    version: WYSIWYG_BRIDGE_VERSION,
    createPipeTableConverter,
    installNoteInput,
    mountNoteEditor,
    mount(config) {
      const host = document.getElementById(config.host_id);
      const bridge = document.getElementById(config.bridge_id);
      const pageStatusBridge = document.getElementById(config.page_status_bridge_id);
      const selectionStatusBridge = document.getElementById(config.selection_status_bridge_id);
      if (!host || !bridge) return { ok: false, error: "找不到 WYSIWYG 挂载点或消息桥" };
      const existing = sessions.get(config.host_id);
      if (config.mount_id !== undefined && existing?.mountId != null && config.mount_id < existing.mountId) {
        return { ok: false, cancelled: true, stale: true };
      }
      sessions.get(config.host_id)?.destroy();
      try {
        sessions.set(config.host_id, new WysiwygBridgeSession({
          host,
          bridge,
          onPageChange: pageStatusBridge ? (status) => {
            const value = JSON.stringify(status);
            if (pageStatusBridge.value === value) return;
            pageStatusBridge.value = value;
            pageStatusBridge.dispatchEvent(new Event("input", { bubbles: true }));
          } : null,
          onSelectionChange: selectionStatusBridge ? (status) => {
            const value = JSON.stringify(status);
            if (selectionStatusBridge.value === value) return;
            selectionStatusBridge.value = value;
            selectionStatusBridge.dispatchEvent(new Event("input", { bubbles: true }));
          } : null,
          ast: config.ast,
          markdown: config.markdown,
          documentRevision: config.document_revision,
          editRevision: config.edit_revision,
          resources: config.resources,
          mountId: config.mount_id,
        }));
        return { ok: true, bridge_version: WYSIWYG_BRIDGE_VERSION };
      } catch (error) {
        return { ok: false, error: String(error) };
      }
    },
    setDocument(hostId, update) {
      return sessions.get(hostId)?.setDocument(update)
        ?? { ok: false, error: "WYSIWYG 会话不存在" };
    },
    viewEpoch(hostId) { return sessions.get(hostId)?.scope?.epoch ?? null; },
    whenReady(hostId, mountId = null) {
      const session = sessions.get(hostId);
      if (mountId !== null && session?.mountId !== mountId) return Promise.resolve({ ok: false, cancelled: true });
      return session?.whenReady() ?? Promise.resolve({ ok: false, error: 'WYSIWYG 会话不存在' });
    },
    navigateHeading(hostId, index) {
      const editor = sessions.get(hostId)?.editor;
      if (!editor || editor.compositionActive || editor.view.composing) return false;
      let ordinal = 0;
      let target = null;
      editor.state.doc.descendants((node, pos) => {
        if (node.type.name === "heading" && ordinal++ === index) target = pos + 1;
      });
      if (target === null) return false;
      editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, target)).scrollIntoView());
      scrollSelectionIntoView(editor.view);
      editor.focus();
      return true;
    },
    search(hostId, query, requested = 0) {
      const editor = sessions.get(hostId)?.editor;
      if (!editor || editor.compositionActive || editor.view.composing) return { index: -1, total: 0 };
      const matches = collectVisibleMatches(editor, query);
      const index = searchIndex(requested, matches.length);
      const match = matches[index];
      if (match) {
        editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, match.from, match.to)).scrollIntoView());
        scrollSelectionIntoView(editor.view);
      }
      return { index, total: matches.length };
    },
    replaceMatches(hostId, query, replacement, requested = 0, all = false) {
      const session = sessions.get(hostId);
      const editor = session?.editor;
      if (!editor || editor.compositionActive || editor.view.composing) return { count: 0, deferred: true };
      session.flushChange("wysiwyg-before-command");
      const matches = collectVisibleMatches(editor, query);
      const selected = all ? matches : matches.slice(searchIndex(requested, matches.length), searchIndex(requested, matches.length) + 1);
      if (!selected.length) return { count: 0 };
      let tr = editor.state.tr;
      // Work backwards so earlier offsets remain valid. One transaction = one undo step.
      for (const match of [...selected].reverse()) tr = tr.insertText(replacement, match.from, match.to);
      editor.view.dispatch(tr);
      session.flushChange("wysiwyg-command", "input", true);
      return { count: selected.length };
    },
    command(hostId, name) {
      return sessions.get(hostId)?.command(name)
        ?? { ok: false, changed: false, error: "WYSIWYG 会话不存在" };
    },
    insertText(hostId, text) {
      const session = sessions.get(hostId);
      if (!session || typeof text !== "string") return { ok: false, error: "WYSIWYG 会话不存在" };
      const editor = session.editor;
      if (editor.compositionActive || editor.view.composing) return { ok: false, deferred: true };
      flushNativeSelection(editor.view);
      session.flushChange("wysiwyg-before-command");
      editor.view.dispatch(editor.state.tr.insertText(text).scrollIntoView());
      session.flushChange("wysiwyg-command", "input", true);
      editor.focus();
      return { ok: true };
    },
    insertImage(hostId, src) {
      return this.insertMedia(hostId, { src, alt: "粘贴的图片" });
    },
    sourceInsertContext(markdown, selection, code) {
      const host = document.getElementById("markdown-editor-host");
      return sourceInsertContext(markdown, selection, code, host && defaultNoteKind(host));
    },
    sourceInsertSpec,
    textInsertContext(hostId, code) {
      const session = sessions.get(hostId);
      const editor = session?.editor;
      if (!editor || editor.compositionActive || editor.view.composing) return null;
      session.flushChange("wysiwyg-before-command");
      return richInsertContext(editor.state, code, code ? "" : target.InfiniteMarkdownEditor.getValue(), defaultNoteKind(editor.view.dom));
    },
    applyTextInsert(hostId, location, payload) {
      const session = sessions.get(hostId);
      const editor = session?.editor;
      if (!editor || session.dirty || editor.compositionActive || editor.view.composing) return false;
      const tr = richInsertTransaction(editor.state, location, payload, defaultNoteKind(editor.view.dom));
      if (!tr?.docChanged) return false;
      editor.view.dispatch(tr.scrollIntoView());
      editor.focus();
      return true;
    },
    insertMedia(hostId, { src, alt, value, block, dataUrl }) {
      const session = sessions.get(hostId);
      if (!session || !(src || value)) return { ok: false, error: "WYSIWYG 会话不存在" };
      const editor = session.editor;
      if (editor.compositionActive || editor.view.composing) return { ok: false, deferred: true };
      session.flushChange("wysiwyg-before-command");
      const nodes = editor.state.schema.nodes;
      const node = src ? nodes.image.create({ src, alt, title: null })
        : (block ? nodes.math_block : nodes.math_inline).create({ value });
      const transaction = editor.state.tr.replaceSelectionWith(node, false);
      if (!transaction.docChanged) return { ok: false };
      // Node views resolve the source synchronously during dispatch, before the
      // Rust resource bundle is committed and sent back to the editor.
      const key = dataUrl && normalizeResourcePath(src);
      if (key) session.resources = { ...session.resources, [key]: dataUrl };
      editor.view.dispatch(transaction.scrollIntoView());
      session.flushChange("wysiwyg-command", "input", true);
      editor.focus();
      return { ok: true };
    },
    setResources(hostId, resources) {
      return sessions.get(hostId)?.setResources(resources)
        ?? { ok: false, error: "WYSIWYG 会话不存在" };
    },
    prepareModeSwitch(hostId) {
      return sessions.get(hostId)?.prepareModeSwitch()
        ?? { ok: false, error: "WYSIWYG 会话不存在" };
    },
    destroy(hostId, mountId = null) {
      const session = sessions.get(hostId);
      if (!session) return { ok: true, destroyed: false };
      if (mountId !== null && session.mountId !== mountId) return { ok: true, destroyed: false, stale: true };
      sessions.delete(hostId);
      return session.destroy();
    },
  });
  target.dispatchEvent?.(new CustomEvent("infinite-wysiwyg-editor-ready"));
  return target.InfiniteWysiwygEditor;
}

if (typeof window !== "undefined" && typeof document !== "undefined") {
  installWysiwygBridge(window);
}
