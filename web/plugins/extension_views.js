import { Disposable, EventEmitter } from '../../packages/plugin-sdk/types.js';

export function createExtensionViews({ target, host, metadata, commandAPI, own, current }) {
  const document = target.document;
  const element = (tag, text) => { if (!document) throw new Error('页面尚未挂载'); const node = document.createElement(tag); if (text !== undefined) node.textContent = text; return node; };
  const guard = () => { if (!current()) throw new Error('插件能力已撤销'); };
  const dom = {
    get document() { guard(); return document; },
    get window() { guard(); return target; },
    mountNoteEditor(element, onChange) {
      guard();
      const editor = target.InfiniteWysiwygEditor?.mountNoteEditor?.(element, onChange);
      if (!editor) return null;
      const cleanup = own(new Disposable(() => editor.destroy()));
      return { markdown: editor.markdown, focus: editor.focus, dispose: () => cleanup.dispose() };
    },
    mount(selector, render) {
      guard(); let parent, child, cleanup;
      const attach = () => {
        if (!current()) return;
        const next = typeof selector === 'string' ? document.querySelector(selector) : selector;
        if (next === parent && (!next || child?.isConnected)) return;
        cleanup?.dispose?.(); if (typeof cleanup === 'function') cleanup(); child?.remove(); cleanup = undefined; child = undefined; parent = next;
        if (!next) return;
        child = element('div'); child.dataset.extension = metadata.pluginId; next.append(child); cleanup = render(child);
      };
      const observer = new target.MutationObserver(attach); observer.observe(document.documentElement, { childList: true, subtree: true }); attach();
      return own(new Disposable(() => { observer.disconnect(); cleanup?.dispose?.(); if (typeof cleanup === 'function') cleanup(); child?.remove(); }));
    },
    injectStyle(css) { guard(); const style = element('style', css); style.dataset.extension = metadata.pluginId; document.head.append(style); return own(new Disposable(() => style.remove())); },
    onDidChangePage(listener) { guard(); const observer = new target.MutationObserver(() => { if (current()) listener(document); }); observer.observe(document.documentElement, { childList: true, subtree: true }); return own(new Disposable(() => observer.disconnect())); },
  };
  function registerView(id, root) {
    guard(); if (!host) throw new Error('侧栏宿主不可用');
    const state = host.state(metadata.pluginId);
    if (state.nativeViews.has(id)) throw new Error(`视图已注册：${id}`);
    state.nativeViews.set(id, root); host.changed();
    return own(new Disposable(() => { if (state.nativeViews.get(id) === root) state.nativeViews.delete(id); root.remove(); host.changed(); }));
  }
  function webview(root) {
    const iframe = element('iframe'); iframe.title = '插件界面'; iframe.style.cssText = 'width:100%;height:100%;min-height:240px;border:0;'; root.append(iframe);
    const messages = own(new EventEmitter()); let html = '', options = {}, state;
    const receive = event => { if (current() && event.source === iframe.contentWindow && event.data?.infiniteWebview === true) { if (event.data.kind === 'state') state = event.data.value; else messages.fire(event.data.value); } };
    target.addEventListener('message', receive); own(new Disposable(() => { target.removeEventListener('message', receive); iframe.remove(); }));
    const update = () => {
      const bootstrap = `<script>globalThis.acquireInfiniteApi=(()=>{let acquired=false,state=${JSON.stringify(state ?? null).replace(/</g, '\\u003c')};return()=>{if(acquired)throw new Error('API already acquired');acquired=true;return{postMessage:value=>parent.postMessage({infiniteWebview:true,value},'*'),getState:()=>state,setState:value=>{state=value;parent.postMessage({infiniteWebview:true,kind:'state',value},'*');return value;}};};})();<\/script>`;
      // Custom UI executes in its own frame. Main-page access is also available
      // through the extension's DOM API; no fake DOM objects are introduced.
      iframe.srcdoc = bootstrap + html;
    };
    return {
      get html() { return html; }, set html(value) { guard(); html = String(value); update(); },
      get options() { return options; }, set options(value) { options = value; },
      onDidReceiveMessage: messages.event,
      async postMessage(value) { guard(); iframe.contentWindow?.postMessage(value, '*'); return iframe.isConnected; },
      asWebviewUri: uri => uri, cspSource: target.location?.origin || '',
    };
  }
  async function choose(title, choices) {
    if (!choices.length) return undefined;
    return prompt(title, choices.filter(item => typeof item === 'string' || item?.title).map(item => ({ item, label: typeof item === 'string' ? item : item.title })));
  }
  function prompt(title, items, options = {}) {
    guard(); if (!document) return Promise.resolve(undefined);
    return new Promise(resolve => {
      const root = element('div'), box = element('div'), input = element('input');
      root.className = 'infinite-extension-picker'; root.style.cssText = 'position:fixed;inset:0;z-index:10000;background:#0006;display:grid;place-items:start center;padding-top:12vh;';
      box.style.cssText = 'background:var(--ie-panel-bg,Canvas);color:CanvasText;padding:16px;min-width:320px;max-height:70vh;overflow:auto;';
      root.setAttribute('role', 'dialog'); root.setAttribute('aria-label', title || '选择'); box.append(element('strong', title || '选择'));
      input.placeholder = options.placeHolder || ''; input.value = options.value || ''; if (options.password) input.type = 'password'; box.append(input);
      const list = element('div'); box.append(list); root.append(box); document.body.append(root);
      const disposal = own(new Disposable(() => { root.remove(); resolve(undefined); }));
      const finish = value => { root.remove(); resolve(value); disposal.dispose(); };
      const draw = () => { list.replaceChildren(); for (const entry of items.filter(entry => entry.label.toLowerCase().includes(input.value.toLowerCase()))) { const button = element('button', entry.label); button.style.display = 'block'; button.onclick = () => finish(entry.item); list.append(button); } };
      input.oninput = draw; draw();
      root.onkeydown = event => { if (event.key === 'Escape') finish(undefined); else if (event.key === 'Enter' && !event.isComposing) { if (options.input) finish(input.value); else list.querySelector('button')?.click(); } };
      root.onclick = event => { if (event.target === root) finish(undefined); }; input.focus();
    });
  }
  const window = {
    registerTreeDataProvider(id, provider) { return this.createTreeView(id, { treeDataProvider: provider }); },
    createTreeView(id, { treeDataProvider: provider }) {
      const root = element('div'), disposal = registerView(id, root), selected = own(new EventEmitter()); let revision = 0;
      const draw = async () => {
        const epoch = ++revision;
        async function children(parent, container) {
          const values = await provider.getChildren(parent);
          if (!current() || epoch !== revision) return;
          for (const value of values ?? []) {
            const item = await provider.getTreeItem(value);
            if (!current() || epoch !== revision) return;
            const row = element('div'), button = element('button', typeof item.label === 'string' ? item.label : item.label?.label || '');
            button.title = typeof item.tooltip === 'string' ? item.tooltip : ''; row.append(button); container.append(row);
            let expanded = item.collapsibleState === 2, nested;
            const expand = async () => { if (!nested) { nested = element('div'); nested.style.paddingInlineStart = '16px'; row.append(nested); await children(value, nested); } nested.hidden = !expanded; };
            button.onclick = async () => { selected.fire({ selection: [value] }); if (item.command) await commandAPI.executeCommand(item.command.command, ...(item.command.arguments ?? [])); else if (item.collapsibleState) { expanded = !expanded; await expand(); } };
            if (expanded) await expand();
          }
        }
        const next = element('div'); await children(undefined, next); if (current() && epoch === revision) root.replaceChildren(next);
      };
      const subscription = provider.onDidChangeTreeData?.(() => void draw().catch(error => { root.textContent = error.message; })); if (subscription) own(subscription);
      void draw().catch(error => { root.textContent = error.message; });
      return { dispose: () => { revision++; subscription?.dispose(); disposal.dispose(); }, onDidChangeSelection: selected.event, get visible() { return root.isConnected && !root.closest('[hidden]'); }, async reveal() { await host.showExtension?.(metadata.pluginId, id); } };
    },
    registerWebviewViewProvider(id, provider) {
      const root = element('div'), disposal = registerView(id, root), disposed = own(new EventEmitter());
      const view = { webview: webview(root), onDidDispose: disposed.event, get visible() { return root.isConnected && !root.closest('[hidden]'); }, show: () => host.showExtension?.(metadata.pluginId, id) };
      Promise.resolve(provider.resolveWebviewView(view, { state: undefined }, { isCancellationRequested: false, onCancellationRequested: () => new Disposable() })).catch(error => { root.textContent = error.message; });
      return own(new Disposable(() => { disposed.fire(); disposal.dispose(); }));
    },
    createWebviewPanel(viewType, title, showOptions, options = {}) {
      const root = element('section'), header = element('header'), label = element('strong', title), close = element('button', '×'), body = element('div');
      root.style.cssText = 'position:fixed;inset:10%;z-index:1000;background:Canvas;color:CanvasText;border:1px solid GrayText;display:flex;flex-direction:column;'; body.style.cssText = 'flex:1;min-height:0;';
      header.append(label, close); root.append(header, body); document.body.append(root);
      const disposed = own(new EventEmitter()), disposal = own(new Disposable(() => { disposed.fire(); root.remove(); })), view = webview(body); view.options = options; close.onclick = () => disposal.dispose();
      return { viewType, webview: view, onDidDispose: disposed.event, get title() { return label.textContent; }, set title(value) { label.textContent = value; }, get visible() { return root.isConnected && !root.hidden; }, reveal() { root.hidden = false; }, dispose: () => disposal.dispose() };
    },
    createStatusBarItem() {
      const button = element('button'); let command, text = '';
      button.onclick = () => { if (command) void commandAPI.executeCommand(typeof command === 'string' ? command : command.command, ...(command.arguments ?? [])); };
      let mounted;
      const disposal = own(new Disposable(() => { mounted?.dispose(); button.remove(); }));
      return { get text() { return text; }, set text(value) { text = value; button.textContent = value; }, get tooltip() { return button.title; }, set tooltip(value) { button.title = value; }, get command() { return command; }, set command(value) { command = value; }, show() { if (!mounted) mounted = dom.mount('.status-bar, .word-status-bar, footer', root => root.append(button)); button.hidden = false; }, hide() { button.hidden = true; }, dispose: () => disposal.dispose() };
    },
    createOutputChannel(name) {
      let content = '';
      // Output is kept independently of its optional visible DOM surface.
      let surface;
      return own({ name, append(value) { content += value; if (surface) surface.textContent = content; }, appendLine(value) { this.append(`${value}\n`); }, replace(value) { content = value; if (surface) surface.textContent = content; }, clear() { this.replace(''); }, show() { if (!surface) { surface = element('pre'); surface.setAttribute('aria-label', name); surface.style.cssText = 'position:fixed;inset:auto 0 0;max-height:30vh;overflow:auto;background:Canvas;color:CanvasText;z-index:999;'; document.body.append(surface); } surface.textContent = content; surface.hidden = false; }, hide() { if (surface) surface.hidden = true; }, dispose() { surface?.remove(); surface = null; } });
    },
  };
  return { window, dom, choose,
    async quickPick(items, options = {}) { return prompt(options.title || options.placeHolder, (await items).map(item => ({ item, label: typeof item === 'string' ? item : item.label })), options); },
    inputBox: (options = {}) => prompt(options.title || options.prompt || '输入', [], { ...options, input: true }),
  };
}
