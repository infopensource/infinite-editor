export type JSONValue = null | boolean | number | string | JSONValue[] | { [key: string]: JSONValue };
export type Dispose = Disposable;
export type Access = 'read' | 'propose';
export interface PluginContext {
  readonly pluginId: string;
  readonly apiVersion: '2.0.0';
  readonly panel: string | null;
  readonly mode: string;
  readonly access: Access;
  readonly scope: 'selection' | 'document';
}
export interface DocumentSession {
  readonly scope: 'selection' | 'document';
  readonly id: string;
  readonly length: number;
  readonly revision: number;
  readonly selection: { readonly anchor: number; readonly head: number };
}
/** Empty before inserts at this scope-relative UTF-16 offset; omitted/null at appends. */
export interface Patch { before: string; after: string; at?: number | null }
export interface AttachmentInfo { id: string; name: string; kind: 'text' | 'image' }
export type Attachment = AttachmentInfo & ({ kind: 'text'; text: string } | { kind: 'image'; url: string });
export interface AttachmentContext { token: string; attachments: AttachmentInfo[] }
export interface ActionPayload { values: Record<string, string>; target?: string; context?: AttachmentContext | null }
export type UITree = {
  type: 'stack' | 'row' | 'text' | 'heading' | 'pre' | 'button' | 'textarea' | 'input' | 'select' | 'details' | 'conversation' | 'timeline' | 'message' | 'activity' | 'composer' | 'notice' | 'changes';
  text?: string;
  children?: UITree[];
  id?: string;
  action?: string;
  value?: string;
  placeholder?: string;
  label?: string;
  options?: { value: string; label: string }[];
  rows?: number;
  open?: boolean;
  disabled?: boolean;
  tone?: 'muted' | 'error' | 'success';
  shortcut?: 'mod-enter' | 'enter';
  role?: 'user' | 'assistant' | 'system';
  status?: 'running' | 'complete' | 'error' | 'pending';
  /** Change this token to explicitly reset an input. Otherwise drafts and focus survive renders. */
  resetKey?: string;
  /** Sent-context token; host renders canonical attachment thumbnails for a message. */
  attachmentContext?: string;
};
export interface ChangeSet {
  id: string; owner: string; document: string; documentRevision: number; baseRevision: number;
  summary: string; status: 'pending' | 'applied' | 'undone' | 'stale' | 'discarded';
  phase: 'before' | 'after'; automatic?: boolean;
  edits: { from: number; to: number; before: string; insert: string; line: number }[];
  locations: ({ from: number; to: number } | null)[];
}
export interface PluginSDK {
  readonly context: PluginContext;
  readonly commands: CommandAPI;
  readonly window: WindowAPI;
  readonly workspace: WorkspaceAPI;
  readonly extensions: ExtensionsAPI;
  readonly dom: DOMAPI;
  readonly process: ProcessAPI;
  readonly ui: {
    render(panel: string, tree: UITree): Promise<void>;
    /** Per-plugin memory only, 64 KB. Survives stop/mode changes; cleared on revocation/update/uninstall. */
    getState<T = JSONValue>(): Promise<T | null>;
    setState(value: JSONValue): Promise<JSONValue>;
    onAction(id: string, handler: (payload: ActionPayload) => unknown | Promise<unknown>): Dispose;
    notify(message: string): Promise<void>;
  };
  readonly document: {
    open(options?: { preferSelection?: boolean }): Promise<DocumentSession>;
    read(session: string, offset?: number, length?: number): Promise<{ offset: number; total: number; markdown: string }>;
    selection(session: string): Promise<{ markdown: string; truncated: boolean }>;
    outline(session: string): Promise<{ headings: { level: number; title: string; offset: number }[] }>;
    propose(session: string, summary: string, edits: Patch[]): Promise<{
      proposalId: string; proposed: number; applied: boolean; awaiting_user_review: boolean; revision?: number; length?: number;
    }>;
  };
  readonly package: {
    status(): Promise<{ available: boolean; id?: string; name?: string; document?: string; layout?: string }>;
    list(path?: string): Promise<{ files: { path: string; bytes: number; directory: boolean; version?: string }[] }>;
    read(path: string, encoding?: 'utf8' | 'base64', offset?: number, length?: number): Promise<{ path: string; content: string; encoding: string; offset: number; total: number; version: string }>;
    write(path: string, content: string, expected?: string | null, encoding?: 'utf8' | 'base64'): Promise<{ applied: boolean; saved?: boolean; cancelled?: boolean }>;
    /** Apply a version 1 .ietheme object to status().layout using its current read version. */
    applyTheme(path: string, theme: { version: 1; id: string; name: string; style: Record<string, JSONValue> }, expected: string): Promise<{ applied: boolean; saved?: boolean; cancelled?: boolean }>;
    delete(path: string, expected: string): Promise<{ applied: boolean; saved?: boolean; cancelled?: boolean }>;
  };
  /** Desktop workspace only. Writes follow the host approval setting; expected is a read version or null for create. */
  readonly files: {
    status(): Promise<{ available: boolean; root?: string; workspace?: string; reason?: string }>;
    list(path?: string): Promise<{ path: string; entries: { name: string; directory: boolean }[] }>;
    read(path: string, offset?: number, length?: number): Promise<{ path: string; content: string; offset: number; total: number; version: string }>;
    write(path: string, content: string, expected?: string | null): Promise<{ applied: boolean; cancelled?: boolean; path?: string; version?: string }>;
  };
  readonly network: {
    /** Whether the host has a credential for this declared connection. Never returns the credential. */
    status?(connection: string): Promise<{ configured: boolean }>;
    /** Optional desktop Claude Agent SDK engine. Connection credentials stay in the host. */
    claude?(connection: string, body: JSONValue, session: string | null,
      onTool: (call: { id: string; name: string; args: Record<string, JSONValue> }) => Promise<JSONValue>,
      onProgress: (update: { kind: 'request' } | { kind: 'text'; content: string }) => void | Promise<void>,
      signal?: AbortSignal): Promise<string>;
    stream(connection: string, path: string, body: JSONValue, session: string | null, onEvent: (event: JSONValue) => void | Promise<void>, signal?: AbortSignal): Promise<void>;
    request<T = JSONValue>(connection: string, path: string, method?: 'GET' | 'POST', body?: JSONValue, session?: string | null): Promise<T>;
  };
  /** Host-issued token from the user's explicit send. Staged files cannot be read. */
  /** Read and reveal this generation's own editor-managed change sets. No apply/approve capability. */
  readonly changes: { discard?(id: string): Promise<void>; get(id: string): Promise<ChangeSet>; list(): Promise<ChangeSet[]>; show(id: string, hunk?: number): Promise<{ id: string; visible: true }>; hide(): Promise<void> };
  readonly attachments: { read(context: string): Promise<Attachment[]> };
  readonly settings: { get(): Promise<Record<string, string | boolean>> };
  readonly storage: { get(key: string): Promise<JSONValue>; set(key: string, value: JSONValue): Promise<void> };
  readonly events: {
    on(name: 'document.changed', handler: (event: { documentRevision: number; editRevision: number }) => unknown | Promise<unknown>): Dispose;
    on(name: 'proposal.applied', handler: (event: { count: number; automatic?: boolean }) => unknown | Promise<unknown>): Dispose;
    on(name: 'proposal.discarded', handler: (event: Record<string, never>) => unknown | Promise<unknown>): Dispose;
  };
}
export type Activate = (context: ExtensionContext) => unknown | Promise<unknown>;
export interface ExtensionContext {
  hasPermission(permission: string): boolean;
  subscriptions: { dispose(): unknown }[];
  readonly api: PluginSDK;
  readonly extensionUri: Uri;
  readonly extensionPath: string;
  readonly extensionMode: number;
  readonly extension: Extension | undefined;
  readonly globalState: Memento;
  readonly workspaceState: Memento;
  asAbsolutePath(path: string): string;
}
export interface Memento { keys(): string[]; get<T>(key: string, fallback?: T): T | undefined; update(key: string, value: unknown): Promise<void> }
export class Disposable { constructor(call: () => unknown); dispose(): void; static from(...items: { dispose(): unknown }[]): Disposable }
export type Event<T> = (listener: (event: T) => unknown, thisArg?: unknown, disposables?: Disposable[]) => Disposable;
export class EventEmitter<T> { event: Event<T>; fire(value: T): void; dispose(): void }
export class Position {
  constructor(line: number, character: number); readonly line: number; readonly character: number;
  compareTo(other: Position): number; isBefore(other: Position): boolean; isBeforeOrEqual(other: Position): boolean;
  isAfter(other: Position): boolean; isAfterOrEqual(other: Position): boolean; isEqual(other: Position): boolean;
  translate(lineDelta?: number, characterDelta?: number): Position; with(line?: number, character?: number): Position;
}
export class Range {
  constructor(start: Position, end: Position); constructor(startLine: number, startCharacter: number, endLine: number, endCharacter: number);
  readonly start: Position; readonly end: Position; readonly isEmpty: boolean; readonly isSingleLine: boolean;
  contains(value: Position | Range): boolean; isEqual(other: Range): boolean; intersection(other: Range): Range | undefined; union(other: Range): Range;
}
export class Selection extends Range {
  constructor(anchor: Position, active: Position); constructor(anchorLine: number, anchorCharacter: number, activeLine: number, activeCharacter: number);
  readonly anchor: Position; readonly active: Position; readonly isReversed: boolean;
}
export class Uri {
  constructor(scheme: string, authority?: string, path?: string, query?: string, fragment?: string);
  readonly scheme: string; readonly authority: string; readonly path: string; readonly query: string; readonly fragment: string; readonly fsPath: string;
  static parse(value: string): Uri; static file(path: string): Uri; static from(parts: { scheme: string; authority?: string; path?: string; query?: string; fragment?: string }): Uri;
  static joinPath(base: Uri, ...parts: string[]): Uri; with(parts: Partial<Uri>): Uri; toString(skipEncoding?: boolean): string;
}
export class TextEdit { constructor(range: Range, newText: string); range: Range; newText: string; static replace(range: Range, text: string): TextEdit; static insert(position: Position, text: string): TextEdit; static delete(range: Range): TextEdit }
export class WorkspaceEdit {
  set(uri: Uri, edits: TextEdit[]): void; get(uri: Uri): TextEdit[]; entries(): [Uri, TextEdit[]][];
  replace(uri: Uri, range: Range, text: string): void; insert(uri: Uri, position: Position, text: string): void; delete(uri: Uri, range: Range): void; readonly size: number;
}
export interface TextLine { readonly lineNumber: number; readonly text: string; readonly range: Range; readonly rangeIncludingLineBreak: Range; readonly firstNonWhitespaceCharacterIndex: number; readonly isEmptyOrWhitespace: boolean }
export interface TextDocument {
  readonly uri: Uri; readonly fileName: string; readonly languageId: string; readonly version: number; readonly lineCount: number;
  readonly isUntitled: boolean; readonly isDirty: boolean; readonly isClosed: boolean; readonly eol: number;
  getText(range?: Range): string; offsetAt(position: Position): number; positionAt(offset: number): Position; lineAt(line: number | Position): TextLine;
  validatePosition(position: Position): Position; validateRange(range: Range): Range;
}
export interface TextEditorEdit { replace(range: Range, text: string): void; insert(position: Position, text: string): void; delete(range: Range): void; setEndOfLine(eol: number): void }
export interface TextEditor { readonly document: TextDocument; selection: Selection; selections: Selection[]; readonly viewColumn: number; edit(callback: (builder: TextEditorEdit) => void, options?: { undoStopBefore?: boolean; undoStopAfter?: boolean }): Promise<boolean>; revealRange(range: Range): void }
export interface CommandAPI {
  registerCommand(id: string, callback: (...args: any[]) => any, thisArg?: any): Disposable;
  registerTextEditorCommand(id: string, callback: (editor: TextEditor, edit: TextEditorEdit, ...args: any[]) => void, thisArg?: any): Disposable;
  executeCommand<T = unknown>(id: string, ...args: any[]): Promise<T>; getCommands(filterInternal?: boolean): Promise<string[]>;
}
export interface Configuration { get<T>(key: string, fallback?: T): T | undefined; has(key: string): boolean; inspect<T>(key: string): { key: string; globalValue?: T }; update(key: string, value: unknown, target?: number): Promise<void> }
export interface WorkspaceAPI {
  readonly textDocuments: TextDocument[]; getConfiguration(section?: string): Configuration;
  onDidChangeTextDocument: Event<{ document: TextDocument; contentChanges: { range: Range; rangeOffset: number; rangeLength: number; text: string }[]; reason?: number }>;
  onDidChangeConfiguration: Event<{ affectsConfiguration(section: string): boolean }>;
  openTextDocument(uri?: Uri): Promise<TextDocument>; applyEdit(edit: WorkspaceEdit): Promise<boolean>;
  fs: { readFile(uri: Uri): Promise<Uint8Array>; writeFile(uri: Uri, content: Uint8Array): Promise<void>; readDirectory(uri: Uri): Promise<[string, number][]> };
}
export interface Extension<T = unknown> { readonly id: string; readonly packageJSON: unknown; readonly extensionUri: Uri; readonly isActive: boolean; readonly exports: T; activate(): Promise<T> }
export interface ExtensionsAPI { readonly all: Extension[]; getExtension<T = unknown>(id: string): Extension<T> | undefined }
export interface DOMAPI {
  mountNoteEditor?(host: HTMLElement, onChange: () => void): (Disposable & { markdown(): string; focus(): void }) | null;
  readonly document: Document; readonly window: Window; mount(selector: string | HTMLElement, render: (root: HTMLElement) => void | (() => void) | Disposable): Disposable; injectStyle(css: string): Disposable; onDidChangePage(listener: (document: Document) => unknown): Disposable }
export interface ProcessAPI { connect(command: string, args?: string[]): Promise<{ request<T = unknown>(method: string, params?: unknown[]): Promise<T>; dispose(): void }> }
export class TreeItem { constructor(label: string, collapsibleState?: number); label: string; collapsibleState: number; tooltip?: string; command?: { command: string; title: string; arguments?: unknown[] } }
export interface TreeDataProvider<T> { getChildren(element?: T): T[] | Promise<T[]>; getTreeItem(element: T): TreeItem | Promise<TreeItem>; onDidChangeTreeData?: Event<T | undefined | null | void> }
export interface TreeView<T> extends Disposable { readonly visible: boolean; onDidChangeSelection: Event<{ selection: T[] }>; reveal(element?: T): Promise<void> }
export interface Webview { html: string; options: Record<string, unknown>; readonly cspSource: string; onDidReceiveMessage: Event<any>; postMessage(value: unknown): Promise<boolean>; asWebviewUri(uri: Uri): Uri }
export interface WebviewView { readonly webview: Webview; readonly visible: boolean; onDidDispose: Event<void>; show(): void }
export interface WebviewPanel extends Disposable { readonly webview: Webview; title: string; readonly viewType: string; readonly visible: boolean; onDidDispose: Event<void>; reveal(): void }
export interface WindowAPI {
  readonly activeTextEditor: TextEditor | undefined; readonly visibleTextEditors: TextEditor[];
  showInformationMessage<T extends string>(message: string, ...items: T[]): Promise<T | undefined>;
  showWarningMessage<T extends string>(message: string, ...items: T[]): Promise<T | undefined>;
  showErrorMessage<T extends string>(message: string, ...items: T[]): Promise<T | undefined>;
  showQuickPick<T extends string | { label: string }>(items: T[] | Promise<T[]>, options?: { title?: string; placeHolder?: string }): Promise<T | undefined>;
  showInputBox(options?: { title?: string; prompt?: string; placeHolder?: string; value?: string; password?: boolean }): Promise<string | undefined>;
  showTextDocument(document: TextDocument): Promise<TextEditor>;
  registerTreeDataProvider<T>(id: string, provider: TreeDataProvider<T>): Disposable;
  createTreeView<T>(id: string, options: { treeDataProvider: TreeDataProvider<T> }): TreeView<T>;
  registerWebviewViewProvider(id: string, provider: { resolveWebviewView(view: WebviewView, context: { state: unknown }, token: { isCancellationRequested: boolean; onCancellationRequested: Event<void> }): unknown }): Disposable;
  createWebviewPanel(viewType: string, title: string, showOptions?: number, options?: Record<string, unknown>): WebviewPanel;
  createStatusBarItem(alignment?: number, priority?: number): { text: string; tooltip: string; command: string | { command: string; arguments?: unknown[] }; show(): void; hide(): void; dispose(): void };
  createOutputChannel(name: string): { readonly name: string; append(value: string): void; appendLine(value: string): void; replace(value: string): void; clear(): void; show(): void; hide(): void; dispose(): void };
}
export class ThemeColor { constructor(id: string); readonly id: string }
export class ThemeIcon { constructor(id: string, color?: ThemeColor); readonly id: string; readonly color?: ThemeColor }
export const TreeItemCollapsibleState: { readonly None: 0; readonly Collapsed: 1; readonly Expanded: 2 };
export const StatusBarAlignment: { readonly Left: 1; readonly Right: 2 };
export const ViewColumn: { readonly Active: -1; readonly Beside: -2; readonly One: 1; readonly Two: 2; readonly Three: 3 };
export const ConfigurationTarget: { readonly Global: 1; readonly Workspace: 2; readonly WorkspaceFolder: 3 };
export const FileType: { readonly Unknown: 0; readonly File: 1; readonly Directory: 2; readonly SymbolicLink: 64 };
export const EndOfLine: { readonly LF: 1; readonly CRLF: 2 };
export const commands: CommandAPI, window: WindowAPI, workspace: WorkspaceAPI, extensions: ExtensionsAPI, dom: DOMAPI;
export const process: ProcessAPI;
export const context: PluginContext;
export const env: { readonly appName: string; readonly language: string; readonly uiKind: number };
export const document: PluginSDK['document'], network: PluginSDK['network'], ui: PluginSDK['ui'], settings: PluginSDK['settings'], storage: PluginSDK['storage'], events: PluginSDK['events'], files: PluginSDK['files'], changes: PluginSDK['changes'], attachments: PluginSDK['attachments'];
declare const packageAPI: PluginSDK['package'];
export { packageAPI as package };
