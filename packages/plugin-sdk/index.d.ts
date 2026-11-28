export type JSONValue = null | boolean | number | string | JSONValue[] | { [key: string]: JSONValue };
export type Dispose = () => void;
export type Access = 'read' | 'propose';
export interface PluginContext {
  readonly pluginId: string;
  readonly apiVersion: '1.9.0';
  readonly panel: string | null;
  readonly mode: string;
  readonly access: Access;
  readonly scope: 'selection' | 'document';
}
export interface DocumentSession {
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
export interface ActionPayload { values: Record<string, string>; context?: AttachmentContext | null }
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
  status?: 'running' | 'complete' | 'error';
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
  readonly commands: { register(id: string, handler: (payload: JSONValue) => unknown | Promise<unknown>): Dispose };
  readonly ui: {
    render(panel: string, tree: UITree): Promise<void>;
    /** Per-plugin memory only, 64 KB. Survives stop/mode changes; cleared on revocation/update/uninstall. */
    getState<T = JSONValue>(): Promise<T | null>;
    setState(value: JSONValue): Promise<JSONValue>;
    onAction(id: string, handler: (payload: ActionPayload) => unknown | Promise<unknown>): Dispose;
    notify(message: string): Promise<void>;
  };
  readonly document: {
    open(): Promise<DocumentSession>;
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
    stream(connection: string, path: string, body: JSONValue, session: string | null, onEvent: (event: JSONValue) => void | Promise<void>): Promise<void>;
    request<T = JSONValue>(connection: string, path: string, method?: 'GET' | 'POST', body?: JSONValue, session?: string | null): Promise<T>;
  };
  /** Host-issued token from the user's explicit send. Staged files cannot be read. */
  /** Read and reveal this generation's own editor-managed change sets. No apply/approve capability. */
  readonly changes: { get(id: string): Promise<ChangeSet>; list(): Promise<ChangeSet[]>; show(id: string, hunk?: number): Promise<{ id: string; visible: true }>; hide(): Promise<void> };
  readonly attachments: { read(context: string): Promise<Attachment[]> };
  readonly settings: { get(): Promise<Record<string, string | boolean>> };
  readonly storage: { get(key: string): Promise<JSONValue>; set(key: string, value: JSONValue): Promise<void> };
  readonly events: {
    on(name: 'document.changed', handler: (event: { documentRevision: number; editRevision: number }) => unknown | Promise<unknown>): Dispose;
    on(name: 'proposal.applied', handler: (event: { count: number; automatic?: boolean }) => unknown | Promise<unknown>): Dispose;
    on(name: 'proposal.discarded', handler: (event: Record<string, never>) => unknown | Promise<unknown>): Dispose;
  };
}
export type Activate = (sdk: PluginSDK) => void | Promise<void>;
/** Runtime values are supplied by the host. This helper only types an entry. */
export function definePlugin(activate: Activate): Activate;
