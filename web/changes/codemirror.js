import { StateEffect, StateField } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, WidgetType } from '@codemirror/view';
import { documentChanges } from './store.js';
const refresh = StateEffect.define();
class ChangeBadge extends WidgetType {
  constructor(store, marker) { super(); this.store = store; this.marker = marker; }
  eq(other) { return this.marker.id === other.marker.id && this.marker.index === other.marker.index; }
  toDOM() { const button = document.createElement('button'); button.type = 'button'; button.className = 'editor-change-marker'; button.dataset.changeId = this.marker.id; button.dataset.hunk = String(this.marker.index); button.setAttribute('aria-label', '查看这处修改'); button.addEventListener('mousedown', e => e.preventDefault()); button.addEventListener('click', () => this.store.show(this.marker.id, this.marker.index)); return button; }
  ignoreEvent() { return true; }
}
export function sourceChanges(target = globalThis) {
  const store = documentChanges(target);
  const field = StateField.define({ create: () => Decoration.none, update(value, tr) {
    if (!tr.effects.some(effect => effect.is(refresh))) return value.map(tr.changes);
    const ranges = [];
    for (const item of store.markers()) {
      const from = Math.min(item.from, tr.newDoc.length), to = Math.min(item.to, tr.newDoc.length);
      if (from < to) ranges.push(Decoration.mark({ class: `editor-change-${item.kind}` }).range(from, to));
      ranges.push(Decoration.widget({ widget: new ChangeBadge(store, item), side: -1 }).range(from));
    }
    return Decoration.set(ranges, true);
  }, provide: field => EditorView.decorations.from(field) });
  const observer = ViewPlugin.fromClass(class {
    constructor(view) { this.draw = () => { if (view.dom.isConnected && !view.composing) view.dispatch({ effects: refresh.of(null) }); }; store.listeners.add(this.draw); queueMicrotask(this.draw); }
    destroy() { store.listeners.delete(this.draw); }
  });
  return [field, observer];
}
