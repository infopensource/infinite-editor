import { ChangeSet, EditorSelection, Text, Transaction } from '@codemirror/state';
import { isolateHistory, undo, undoDepth } from '@codemirror/commands';

// One edge per CodeMirror undo group. A new edit after undo keeps the old
// descendants available in the timeline, but starts a new redo path.
const LIMIT = 1000;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const text = value => Text.of(value.split('\n'));
const selection = state => state.selection.toJSON();
const fromSelection = value => EditorSelection.fromJSON(value);

export class DocumentHistory {
  nodes = new Map();
  checkpoints = new Map();
  future = [];
  next = 1;

  constructor(state, field, richField, richEffect) {
    this.richField = richField;
    this.richEffect = richEffect;
    this.field = field;
    this.root(state);
  }

  root(state) {
    const id = this.next++;
    this.nodes.set(id, { id, time: Date.now(), body: state.doc.toString(),
      furniture: state.field(this.field), after: selection(state), origin: '初始版本' });
    this.head = id;
    this.future = [];
  }

  path(id) {
    const path = [];
    while (id) {
      const node = this.nodes.get(id);
      if (!node || path.length >= this.nodes.size) throw Error('历史链无效');
      path.push(node);
      id = node.parent;
    }
    return path.reverse();
  }

  snapshot(id) {
    const path = this.path(id);
    let start = path.findLastIndex(node => this.checkpoints.has(node.id));
    let current = start < 0 ? { doc: text(path[0].body), furniture: path[0].furniture }
      : this.checkpoints.get(path[start].id);
    for (let i = Math.max(start + 1, 1); i < path.length; i++) {
      const node = path[i];
      current = { doc: ChangeSet.fromJSON(node.delta).apply(current.doc),
        furniture: node.furniture ?? current.furniture };
      if (i % 50 === 0) this.checkpoints.set(node.id, current);
    }
    return current;
  }

  record(tr, origin) {
    const changed = tr.startState.field(this.field) !== tr.state.field(this.field);
    if (!tr.docChanged && !changed) return;
    const last = this.nodes.get(this.head);
    if (tr.isUserEvent('undo') && !last.parent) {
      // The bounded journal may have trimmed a step still in the live stack.
      const future = this.future;
      this.root(tr.state);
      const root = this.nodes.get(this.head);
      this.nodes.delete(root.id);
      this.nodes = new Map([[root.id, root], ...this.nodes]);
      Object.assign(last, { parent: root.id, delta: tr.changes.invert(tr.startState.doc).toJSON(),
        before: selection(tr.state) });
      delete last.body;
      this.future = [...future, last.id];
      this.trim();
      return;
    }
    if (tr.isUserEvent('undo') && last.parent) {
      this.future.push(last.id);
      this.head = last.parent;
    } else if (tr.isUserEvent('redo') && this.future.length) {
      this.head = this.future.pop();
    } else {
      const join = last.parent && !this.future.length && undoDepth(tr.state) === undoDepth(tr.startState);
      const node = join ? last : { id: this.next++, parent: last.id, before: selection(tr.startState),
        richBefore: tr.startState.field(this.richField)?.selection };
      node.richAfter = tr.state.field(this.richField)?.selection;
      node.delta = (join ? ChangeSet.fromJSON(last.delta).compose(tr.changes) : tr.changes).toJSON();
      if (changed) node.furniture = tr.state.field(this.field);
      Object.assign(node, { after: selection(tr.state), origin, time: Date.now() });
      this.nodes.set(node.id, node);
      this.checkpoints.delete(node.id);
      this.head = node.id;
      this.future = [];
    }
    this.trim();
  }

  trim() {
    // Promote surviving children to complete roots before dropping a parent.
    while (this.nodes.size > LIMIT + 1 + (this.recoveries?.size ?? 0)) {
      const id = Array.from(this.nodes.keys()).find(key => !this.recoveries?.has(key));
      if (id === this.head) {
        const tail = Array.from(this.nodes.keys()).findLast(key => !this.recoveries?.has(key));
        this.nodes.delete(tail);
        this.future = this.future.filter(item => item !== tail);
        this.checkpoints.delete(tail);
        continue;
      }
      for (const child of this.nodes.values()) {
        if (child.parent !== id) continue;
        const { doc, furniture } = this.snapshot(child.id);
        Object.assign(child, { body: doc.toString(), furniture });
        delete child.parent;
        delete child.delta;
      }
      this.nodes.delete(id);
      this.checkpoints.delete(id);
    }
  }

  encode(state, saved = false) {
    // Recovery candidates belong only to the recovery UI. Never copy other
    // unsaved tabs into a document's archive or portable package.
    const nodes = Array.from(this.nodes.values()).filter(node => !this.recoveries?.has(node.id))
      .map(node => saved && node.id === this.head ? { ...node, saved: true } : node);
    return JSON.stringify({ version: 1, nodes, head: this.head, future: this.future,
      selection: selection(state), rich: state.field(this.richField)?.selection });
  }

  // Rebuild using public transactions, including inverted metadata effects.
  // No DOM dispatch, plugin notifications or revision bumps during replay.
  load(raw, initial, create, furnitureEffect, detached = false) {
    const data = JSON.parse(raw);
    if (data.version !== 1 || !Array.isArray(data.nodes) || data.nodes.length > LIMIT + 1
      || !Array.isArray(data.future) || data.future.length > LIMIT) throw Error('不支持的历史格式');
    const lengths = new Map();
    this.nodes.clear();
    for (const node of data.nodes) {
      if (!Number.isSafeInteger(node.id) || node.id < 1 || node.id > Number.MAX_SAFE_INTEGER - LIMIT || this.nodes.has(node.id)
        || (node.parent ? !this.nodes.has(node.parent) : typeof node.body !== 'string')) throw Error('历史节点无效');
      if (node.parent) {
        const changes = ChangeSet.fromJSON(node.delta);
        if (changes.length !== lengths.get(node.parent) || fromSelection(node.before).ranges.some(r => r.to > changes.length))
          throw Error('历史修改范围无效');
        lengths.set(node.id, changes.newLength);
      } else {
        if (!node.furniture || typeof node.body !== 'string') throw Error('无效的历史起点');
        lengths.set(node.id, node.body.length);
      }
      if (fromSelection(node.after).ranges.some(r => r.to > lengths.get(node.id))) throw Error('历史选区无效');
      this.nodes.set(node.id, node);
      this.next = Math.max(this.next, node.id + 1);
    }
    this.head = data.head;
    this.future = data.future;
    if (!this.nodes.has(this.head)) throw Error('历史位置无效');
    if (detached) {
      this.detached = this.head;
      return initial;
    }
    const current = this.snapshot(this.head);
    if (!initial.doc.eq(current.doc) || !same(initial.field(this.field), current.furniture)) {
      this.detached = this.head;
      this.root(initial);
      this.trim();
      return initial;
    }
    const [root, ...steps] = this.path(this.head);
    let parent = this.head;
    for (const id of [...this.future].reverse()) {
      const node = this.nodes.get(id);
      if (node?.parent !== parent) throw Error('重做路径无效');
      steps.push(node);
      parent = id;
    }
    let state = create(root.body, root.furniture);
    for (const node of steps) {
      state = state.update({ selection: fromSelection(node.before),
        effects: node.richBefore ? this.richEffect.of({ selection: node.richBefore }) : [],
        annotations: Transaction.addToHistory.of(false) }).state;
      state = state.update({ changes: ChangeSet.fromJSON(node.delta),
        selection: fromSelection(node.after), annotations: isolateHistory.of('full'),
        effects: [node.furniture && furnitureEffect.of(node.furniture),
          node.richAfter && this.richEffect.of({ selection: node.richAfter })].filter(Boolean) }).state;
    }
    for (const _ of this.future) {
      if (!undo({ state, dispatch: tr => { state = tr.state; } })) throw Error('无法恢复重做记录');
    }
    if (!state.doc.eq(initial.doc) || !same(state.field(this.field), initial.field(this.field))) throw Error('历史与正文不符');
    return state.update({ selection: fromSelection(data.selection),
      effects: data.rich ? this.richEffect.of({ selection: data.rich }) : [],
      annotations: Transaction.addToHistory.of(false) }).state;
  }
}
