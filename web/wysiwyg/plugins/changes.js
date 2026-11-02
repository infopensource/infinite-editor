import { Plugin, PluginKey } from 'prosemirror-state';
import { Decoration, DecorationSet } from 'prosemirror-view';
import { documentChanges } from '../../changes/store.js';
const key = new PluginKey('infinite-document-changes');
export function changesPlugin(options) {
  const store = documentChanges(typeof window === 'undefined' ? globalThis : window);
  return new Plugin({ key, state: {
    init: () => DecorationSet.empty,
    apply(tr, previous) {
      if (!tr.getMeta(key)) return previous.map(tr.mapping, tr.doc);
      const editor = options.editor?.(); if (!editor) return DecorationSet.empty;
      const snapshot = editor.projection.snapshot(tr.doc), mapper = editor.projection.sourceMapper(tr.doc, store.snapshot?.markdown || snapshot.markdown), decorations = [];
      for (const item of store.markers()) {
        const from = mapper.sourceToProseMirror(item.from), to = mapper.sourceToProseMirror(item.to);
        if (from < to) decorations.push(Decoration.inline(from, to, { class: `editor-change-${item.kind}` }));
        decorations.push(Decoration.widget(Math.min(tr.doc.content.size, Math.max(0, from)), () => {
          const marker = document.createElement('button'); marker.type = 'button'; marker.className = 'editor-change-marker'; marker.dataset.changeId = item.id; marker.dataset.hunk = String(item.index); marker.contentEditable = 'false'; marker.setAttribute('aria-label', '查看这处修改'); marker.addEventListener('mousedown', event => event.preventDefault()); marker.addEventListener('click', () => store.show(item.id, item.index)); return marker;
        }, { side: -1, key: `${item.id}:${item.index}`, ignoreSelection: true, stopEvent: () => true }));
      }
      return DecorationSet.create(tr.doc, decorations);
    },
  }, props: { decorations: state => key.getState(state) }, view(view) {
    const draw = () => { if (!view.isDestroyed && view.dom.isConnected && !view.composing) view.dispatch(view.state.tr.setMeta(key, true).setMeta('addToHistory', false)); };
    store.listeners.add(draw); queueMicrotask(draw);
    return { destroy() { store.listeners.delete(draw); } };
  } });
}
