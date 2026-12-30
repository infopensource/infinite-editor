import { bindingIndex, defaultBindings, displayKey, shortcutCommands, shortcutKey, shortcutStorageKey } from './shortcut_keys.js';
import { openShortcutDialog } from './shortcut_dialog.js';

const localCommands = new Set(['undo', 'redo', 'bold', 'italic', 'strike', 'underline']);
const dialogSelector = 'dialog[open], [role="dialog"]:not([hidden]), [data-slot="dialog-content"]';
const bridgeCommands = new Set(['new', 'new_markdown', 'open', 'view_rich', 'view_source', 'view_split',
  'ribbon', 'ruler', 'image', 'formula', 'footnote', 'endnote', 'code_block', 'page_furniture']);

export function installShortcuts(target) {
  if (target.InfiniteShortcuts) return target.InfiniteShortcuts;
  const doc = target.document;
  const mac = /Mac|iPad|iPhone/.test(target.navigator.platform);
  const desktop = !!target.ipc;
  const commands = shortcutCommands({ mac, desktop });
  const defaults = defaultBindings(commands);
  const original = bindingIndex(commands, defaults, mac);
  let bindings = defaults, index = original;
  try {
    const stored = JSON.parse(target.localStorage.getItem(shortcutStorageKey));
    if (stored?.version === 1) {
      const loaded = { ...defaults, ...stored.bindings };
      index = bindingIndex(commands, loaded, mac);
      bindings = loaded;
    }
  } catch { /* Invalid or unavailable device storage leaves the defaults active. */ }

  const caption = id => bindings[id]?.map(key => displayKey(key, mac)).join(' / ') || '';
  function updateHints() {
    for (const button of doc.querySelectorAll('[data-shortcut-command], [data-table-ribbon-command]')) {
      const id = button.dataset.shortcutCommand ?? button.dataset.tableRibbonCommand;
      const base = button.dataset.shortcutLabel ??= button.title || button.getAttribute('aria-label') || '';
      const keys = caption(id);
      button.title = keys && (!button.disabled || !id.startsWith('align_')) ? base + ' (' + keys + ')' : base;
    }
    const search = doc.getElementById('title-search');
    if (search) search.placeholder = caption('find') ? '搜索 (' + caption('find') + ')' : '搜索';
  }
  function save(next) {
    index = bindingIndex(commands, next, mac);
    bindings = next;
    updateHints();
    try {
      target.localStorage.setItem(shortcutStorageKey, JSON.stringify({ version: 1, bindings }));
      return true;
    } catch { return false; }
  }
  function open() {
    openShortcutDialog(target, { commands, bindings, mac, save,
      pluginKeys: () => target.InfinitePluginShortcuts?.keys(mac) ?? new Map() });
  }

  function keydown(event) {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
    const key = shortcutKey(event, mac);
    if (!key || (!index.has(key) && !original.has(key))) return;
    const node = event.target?.closest ? event.target : doc.activeElement;
    const shell = doc.querySelector('.word-shell');
    if (!shell) return;
    const local = node?.closest('.page-furniture-text-editor, .note-editor');
    const rich = node?.closest('#infinite-prosemirror-host .ProseMirror');
    const source = node?.closest('#markdown-editor-host .cm-content');
    const command = index.get(key);
    const previous = original.get(key);
    const consume = () => { event.preventDefault(); event.stopImmediatePropagation(); };
    if (local) {
      const allowed = id => localCommands.has(id) && (id !== 'underline' || local.classList.contains('page-furniture-text-editor'));
      if (allowed(command?.id)) {
        consume();
        if (!event.repeat) local.dispatchEvent(new target.CustomEvent('infinite-local-command', { detail: command.id }));
      } else if (allowed(previous?.id)) consume();
      return;
    }
    if (node?.closest(dialogSelector) || doc.querySelector('dialog[open], [aria-modal=true]:not([hidden])')) return;
    const member = shell.dataset.memberSelected === 'true';
    const body = !member && (rich || source) && !node.closest('input,textarea,select,[contenteditable=false]');
    // Once a binding is removed the editor's built-in keymaps must not run it again.
    if (!command || command.scope === 'header' || (command.scope === 'rich' && !rich)
      || (command.scope === 'table' && (!rich || doc.getElementById('table-context-bridge')?.value !== 'true'))) {
      if (body && previous && previous.scope !== 'global' && previous.scope !== 'header'
        && (previous.scope !== 'rich' || rich)) consume();
      return;
    }
    const { id, scope } = command;
    if (scope !== 'global' && !body) return;
    if (member && !['save', 'find', 'replace', 'shortcuts', 'open', 'new', 'new_markdown'].includes(id)) return;
    if (!body && node?.closest('input,textarea,select,[contenteditable=true]')) {
      const searchable = node.closest('#title-search, #title-replace, .package-text-editor');
      if (key === 'Shift+Enter' || (!['save', 'shortcuts'].includes(id) && !(searchable && ['find', 'replace'].includes(id)))) return;
    }
    if (id === 'palette' && !target.InfinitePluginShortcuts) return;
    if (id.startsWith('zoom_') && !shell.querySelector('.zoom-slider')) return;
    consume();
    if (event.repeat && !id.startsWith('zoom_')) return;
    if (id === 'shortcuts') open();
    else if (id === 'save') doc.getElementById('title-save')?.click();
    else if (id === 'find' || id === 'replace') doc.dispatchEvent(new target.CustomEvent('infinite-search-open', { detail: id }));
    else if (id === 'palette') target.InfinitePluginShortcuts.open();
    else if (id.startsWith('zoom_')) target.dispatchEvent(new target.CustomEvent('infinite-zoom-command', { detail: id }));
    else if (bridgeCommands.has(id)) {
      const bridge = doc.getElementById('shortcut-bridge');
      if (bridge) {
        bridge.value = id;
        bridge.dispatchEvent(new target.Event('input', { bubbles: true }));
      }
    } else if (rich) target.InfiniteWysiwygEditor?.command('infinite-prosemirror-host', id);
    else target.InfiniteMarkdownEditor?.command(id);
  }
  target.addEventListener('keydown', keydown, true);
  doc.addEventListener('click', event => {
    if (event.target.closest?.('[data-open-shortcuts]')) open();
  });
  updateHints();
  return target.InfiniteShortcuts = { open, caption, updateHints };
}
