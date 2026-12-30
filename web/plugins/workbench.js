// Contribution points are independent of the extension module's lifetime:
// clicking a contributed command activates its owner on demand.
export function installWorkbench({ host, target }) {
  const document = target.document; if (!document) return { draw() {}, dispose() {} };
  const toolbar = document.createElement('div'); toolbar.className = 'infinite-extension-toolbar';
  toolbar.setAttribute('aria-label', '扩展工具');
  const viewActions = document.createElement('div'), statusActions = document.createElement('div');
  let signature = '', disposed = false, contextMenu, palette;
  const context = key => key === 'editorTextFocus' || key === 'editorFocus' ? !!document.activeElement?.closest('.cm-editor,.ProseMirror')
    : key === 'editorLangId' ? 'markdown' : key === 'view' ? document.querySelector('#plugin-contributions .active')?.dataset.panel : host.contextKeys.get(key);
  const when = expression => {
    if (!expression) return true;
    return expression.split('||').some(or => or.split('&&').every(part => {
      const value = part.trim(), equal = value.match(/^([\w.]+)\s*(===|==|!==|!=)\s*['"]?([\w.-]+)['"]?$/);
      if (equal) { const result = String(context(equal[1])) === equal[3]; return equal[2].includes('!') ? !result : result; }
      return value.startsWith('!') ? !context(value.slice(1).trim()) : !!context(value);
    }));
  };
  const contributions = () => [...host.registry.entries].filter(([, entry]) => entry.enabled);
  const command = (id, entry, item) => ({ id: item.command.includes('.') ? item.command : `${id}.${item.command}`, title: entry.package.manifest.commands.find(command => command.id === item.command)?.title ?? item.command });
  const run = (id, ...args) => { void host.executeCommand(id, ...args).catch(error => { host.lastNotice = { id: id.split('.').slice(0, 2).join('.'), message: error.message }; host.changed(); }); };
  host.commandPalette = () => {
    palette?.remove(); palette = document.createElement('div'); palette.setAttribute('role', 'dialog'); palette.setAttribute('aria-label', '命令面板');
    palette.style.cssText = 'position:fixed;top:12%;left:25%;width:50%;padding:16px;max-height:70vh;overflow:auto;z-index:10000;background:Canvas;color:CanvasText;border:1px solid GrayText;';
    const input = document.createElement('input'), list = document.createElement('div'); input.placeholder = '输入命令名称…'; palette.append(input, list);
    const draw = () => {
      list.replaceChildren();
      for (const [id, entry] of contributions()) for (const item of entry.package.manifest.commands ?? []) {
        const rule = entry.package.manifest.contributes?.menus?.commandPalette?.find(menu => menu.command === item.id);
        if (!when(rule?.when) || !item.title.toLowerCase().includes(input.value.toLowerCase())) continue;
        const button = document.createElement('button'); button.textContent = item.title; button.style.display = 'block'; button.onclick = () => { palette.remove(); run(item.id.includes('.') ? item.id : `${id}.${item.id}`); }; list.append(button);
      }
    };
    input.oninput = draw; palette.onkeydown = event => { if (event.key === 'Escape') palette.remove(); else if (event.key === 'Enter' && !event.isComposing) list.querySelector('button')?.click(); };
    draw(); document.body.append(palette); input.focus();
  };
  function draw() {
    if (disposed) return;
    const root = document.querySelector('.ribbon-panel, .ribbon, .word-ribbon, .word-shell');
    if (root && toolbar.parentElement !== root) root.append(toolbar);
    const viewHeader = document.querySelector('.plugin-header-actions'); if (viewHeader && viewActions.parentElement !== viewHeader) viewHeader.prepend(viewActions);
    const status = document.querySelector('.status-bar, .word-status-bar, footer'); if (status && statusActions.parentElement !== status) status.append(statusActions);
    const entries = contributions(), next = JSON.stringify(entries.map(([id, entry]) => [id, entry.package.integrity, entry.package.manifest.contributes])) + JSON.stringify([...host.contextKeys]) + JSON.stringify([context('view'), context('editorTextFocus')]);
    if (signature === next) return;
    signature = next; toolbar.replaceChildren(); viewActions.replaceChildren(); statusActions.replaceChildren();
    for (const [id, entry] of entries) for (const location of ['toolbar', 'editor/title', 'view/title', 'statusBar']) for (const item of entry.package.manifest.contributes?.menus?.[location] ?? []) {
      if (!when(item.when)) continue;
      const binding = command(id, entry, item), button = document.createElement('button'); button.textContent = binding.title; button.dataset.command = binding.id;
      button.onclick = () => run(binding.id); (location === 'view/title' ? viewActions : location === 'statusBar' ? statusActions : toolbar).append(button);
    }
    toolbar.hidden = !toolbar.childElementCount;
  }
  target.InfinitePluginShortcuts = {
    open: () => host.commandPalette(),
    keys(mac) {
      const platform = mac ? 'mac' : /Win/.test(target.navigator?.platform || '') ? 'win' : 'linux';
      const result = new Map();
      for (const [id, entry] of contributions()) for (const binding of entry.package.manifest.contributes?.keybindings ?? []) {
        const parts = (binding[platform] || binding.key).toLowerCase().split('+');
        const key = [parts.includes(mac ? 'cmd' : 'ctrl') && 'Mod', mac && parts.includes('ctrl') && 'Ctrl',
          !mac && parts.includes('cmd') && 'Meta', parts.includes('alt') && 'Alt', parts.includes('shift') && 'Shift',
          parts.at(-1).toUpperCase()].filter(Boolean).join('+');
        result.set(key, command(id, entry, binding).title);
      }
      return result;
    },
  };
  const keydown = event => {
    if (event.defaultPrevented || event.isComposing || event.repeat || event.keyCode === 229
      || event.getModifierState?.('AltGraph') || event.target.closest?.('dialog, [role="dialog"], input, textarea, select')) return;
    if (!target.InfiniteShortcuts && (event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === 'p') { event.preventDefault(); host.commandPalette(); return; }
    for (const [id, entry] of contributions()) for (const binding of entry.package.manifest.contributes?.keybindings ?? []) {
      if (!when(binding.when)) continue;
      const platform = /Mac/.test(target.navigator?.platform || '') ? 'mac' : /Win/.test(target.navigator?.platform || '') ? 'win' : 'linux';
      const key = (binding[platform] || binding.key).toLowerCase().split('+');
      if (key.includes('ctrl') !== event.ctrlKey || key.includes('cmd') !== event.metaKey || key.includes('alt') !== event.altKey || key.includes('shift') !== event.shiftKey || key.at(-1) !== event.key.toLowerCase()) continue;
      event.preventDefault(); run(command(id, entry, binding).id, binding.args); return;
    }
  };
  const menu = event => {
    contextMenu?.remove(); if (!event.target.closest('.cm-editor,.ProseMirror')) return;
    const items = contributions().flatMap(([id, entry]) => (entry.package.manifest.contributes?.menus?.['editor/context'] ?? []).filter(item => when(item.when)).map(item => command(id, entry, item)));
    if (!items.length) return;
    event.preventDefault(); contextMenu = document.createElement('div'); contextMenu.setAttribute('role', 'menu');
    contextMenu.style.cssText = `position:fixed;left:${event.clientX}px;top:${event.clientY}px;z-index:9999;background:Canvas;color:CanvasText;padding:8px;border:1px solid GrayText;`;
    for (const item of items) { const button = document.createElement('button'); button.setAttribute('role', 'menuitem'); button.textContent = item.title; button.onclick = () => { contextMenu.remove(); run(item.id); }; contextMenu.append(button); }
    document.body.append(contextMenu);
  };
  const closeMenu = event => { if (!contextMenu?.contains(event.target)) contextMenu?.remove(); };
  const observer = new target.MutationObserver(() => { if (!toolbar.isConnected || !viewActions.isConnected && document.querySelector('.plugin-header-actions') || !statusActions.isConnected && document.querySelector('.status-bar, .word-status-bar, footer')) draw(); }); observer.observe(document.documentElement, { childList: true, subtree: true });
  document.addEventListener('keydown', keydown); document.addEventListener('contextmenu', menu); document.addEventListener('pointerdown', closeMenu); document.addEventListener('focusin', draw); document.addEventListener('focusout', draw); document.addEventListener('infinite:sidebar-changed', draw);
  draw();
  return { draw, dispose() { disposed = true; delete target.InfinitePluginShortcuts; delete host.commandPalette; observer.disconnect(); toolbar.remove(); viewActions.remove(); statusActions.remove(); palette?.remove(); contextMenu?.remove(); document.removeEventListener('keydown', keydown); document.removeEventListener('contextmenu', menu); document.removeEventListener('pointerdown', closeMenu); document.removeEventListener('focusin', draw); document.removeEventListener('focusout', draw); document.removeEventListener('infinite:sidebar-changed', draw); } };
}
