export class Disposable {
  constructor(call = () => {}) { this.call = call; }
  dispose() { const call = this.call; this.call = null; call?.(); }
  static from(...items) { return new Disposable(() => { for (const item of items.reverse()) item?.dispose(); }); }
}
export class EventEmitter {
  listeners = new Set();
  event = (listener, thisArg, disposables) => {
    const handler = thisArg ? listener.bind(thisArg) : listener;
    this.listeners.add(handler);
    const item = new Disposable(() => this.listeners.delete(handler));
    disposables?.push(item); return item;
  };
  fire(value) { for (const listener of [...this.listeners]) { try { Promise.resolve(listener(value)).catch(() => {}); } catch { /* Isolate listeners. */ } } }
  dispose() { this.listeners.clear(); }
}
export class Position {
  constructor(line, character) {
    if (!Number.isInteger(line) || !Number.isInteger(character) || line < 0 || character < 0) throw new RangeError('无效文档位置');
    this.line = line; this.character = character;
  }
  compareTo(other) { return this.line - other.line || this.character - other.character; }
  isBefore(other) { return this.compareTo(other) < 0; }
  isBeforeOrEqual(other) { return this.compareTo(other) <= 0; }
  isAfter(other) { return this.compareTo(other) > 0; }
  isAfterOrEqual(other) { return this.compareTo(other) >= 0; }
  isEqual(other) { return this.compareTo(other) === 0; }
  translate(lineDelta = 0, characterDelta = 0) { return new Position(this.line + lineDelta, this.character + characterDelta); }
  with(line = this.line, character = this.character) { return new Position(line, character); }
}
export class Range {
  constructor(start, end, endLine, endCharacter) {
    if (typeof start === 'number') { start = new Position(start, end); end = new Position(endLine, endCharacter); }
    [this.start, this.end] = start.compareTo(end) <= 0 ? [start, end] : [end, start];
  }
  get isEmpty() { return this.start.isEqual(this.end); }
  get isSingleLine() { return this.start.line === this.end.line; }
  contains(value) { return value instanceof Range ? this.contains(value.start) && this.contains(value.end) : this.start.isBeforeOrEqual(value) && this.end.isAfterOrEqual(value); }
  isEqual(other) { return this.start.isEqual(other.start) && this.end.isEqual(other.end); }
  intersection(other) { const start = this.start.isAfter(other.start) ? this.start : other.start, end = this.end.isBefore(other.end) ? this.end : other.end; return start.isAfter(end) ? undefined : new Range(start, end); }
  union(other) { return new Range(this.start.isBefore(other.start) ? this.start : other.start, this.end.isAfter(other.end) ? this.end : other.end); }
}
export class Selection extends Range {
  constructor(anchor, active, activeLine, activeCharacter) {
    if (typeof anchor === 'number') { anchor = new Position(anchor, active); active = new Position(activeLine, activeCharacter); }
    super(anchor, active); this.anchor = anchor; this.active = active;
  }
  get isReversed() { return this.anchor.isAfter(this.active); }
}
export class Uri {
  constructor(scheme, authority = '', path = '', query = '', fragment = '') { Object.assign(this, { scheme, authority, path, query, fragment }); }
  static parse(value) { const url = new URL(value); return new Uri(url.protocol.slice(0, -1), url.host, decodeURIComponent(url.pathname), url.search.slice(1), url.hash.slice(1)); }
  static file(path) { return new Uri('file', '', path.startsWith('/') ? path : `/${path}`); }
  static from(parts) { return new Uri(parts.scheme, parts.authority, parts.path, parts.query, parts.fragment); }
  static joinPath(base, ...parts) { return base.with({ path: [base.path.replace(/\/$/, ''), ...parts].join('/') }); }
  with(parts) { return Uri.from({ ...this, ...parts }); }
  get fsPath() { return this.path; }
  toString(skipEncoding = false) { const path = skipEncoding ? this.path : this.path.split('/').map(encodeURIComponent).join('/'); return `${this.scheme}://${this.authority}${path}${this.query ? `?${this.query}` : ''}${this.fragment ? `#${this.fragment}` : ''}`; }
  toJSON() { return { scheme: this.scheme, authority: this.authority, path: this.path, query: this.query, fragment: this.fragment }; }
}
export class TextEdit {
  constructor(range, newText) { this.range = range; this.newText = newText; }
  static replace(range, text) { return new TextEdit(range, text); }
  static insert(position, text) { return new TextEdit(new Range(position, position), text); }
  static delete(range) { return new TextEdit(range, ''); }
}
export class WorkspaceEdit {
  edits = new Map();
  set(uri, edits) { this.edits.set(uri.toString(), { uri, edits }); }
  get(uri) { return this.edits.get(uri.toString())?.edits ?? []; }
  entries() { return [...this.edits.values()].map(({ uri, edits }) => [uri, edits]); }
  replace(uri, range, text) { this.set(uri, [...this.get(uri), TextEdit.replace(range, text)]); }
  insert(uri, position, text) { this.replace(uri, new Range(position, position), text); }
  delete(uri, range) { this.replace(uri, range, ''); }
  get size() { return this.edits.size; }
}
export class TreeItem { constructor(label, collapsibleState = 0) { this.label = label; this.collapsibleState = collapsibleState; } }
export class ThemeIcon { constructor(id, color) { this.id = id; this.color = color; } }
export class ThemeColor { constructor(id) { this.id = id; } }
export const TreeItemCollapsibleState = Object.freeze({ None: 0, Collapsed: 1, Expanded: 2 });
export const StatusBarAlignment = Object.freeze({ Left: 1, Right: 2 });
export const ViewColumn = Object.freeze({ Active: -1, Beside: -2, One: 1, Two: 2, Three: 3 });
export const ConfigurationTarget = Object.freeze({ Global: 1, Workspace: 2, WorkspaceFolder: 3 });
export const FileType = Object.freeze({ Unknown: 0, File: 1, Directory: 2, SymbolicLink: 64 });
export const EndOfLine = Object.freeze({ LF: 1, CRLF: 2 });
