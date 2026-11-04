import { node, button, field, renderTree } from './ui.js';
import { icon } from './icons.js';
import { createAttachmentViewer } from './attachment_view.js';
import { readAttachment } from './attachments.js';
import { createReviewRenderer } from './review.js';
import { createManager } from './manager.js';
const input = (type, value = '') => { const el = node('input', null, { type, autocomplete: 'off' }); el.value = value; return el; };
export function createPluginPanel({ target, root, host, registry, connections, catalog, onDispose }) {
  let selected = null, selectedPanel = null, view = 'manager', treeReference = null, scheduled = false, disposed = false, noticeReference, contributionsSignature = '';
  const attachmentViewer = createAttachmentViewer(target.document || document);
  const heading = node('strong', '插件管理'), header = node('header', null, { class: 'plugin-panel-header' });
  const headerActions = node('div', null, { class: 'plugin-header-actions' });
  function iconButton(kind, title, action) { const el = button('', action); el.append(icon(kind, 16)); el.title = title; el.setAttribute('aria-label', title); return el; }
  const close = () => { if (target.InfiniteSidebar) target.InfiniteSidebar.close(); else root.hidden = true; };
  const newSession = iconButton('plus', '新会话', () => safe(async () => {
    if (!selected) return;
    const id = selected; attachmentViewer.close(); host.deactivate(id); host.state(id).viewState = null; host.state(id).attachments.clear(); content.replaceChildren(); treeReference = null;
    await host.activate(id); draw(); content.querySelector('textarea')?.focus();
  }));
  const settingsToggle = iconButton('settings', '连接与插件设置', () => {
    const settings = controls.querySelector('.plugin-settings'); if (settings) { settings.hidden = !settings.hidden; if (!settings.hidden) settings.querySelector('input')?.focus(); }
  });
  const refresh = iconButton('refresh', '刷新插件列表', () => manager.draw());
  headerActions.append(newSession, settingsToggle, refresh, iconButton('close', '隐藏侧栏', close)); header.append(heading, headerActions);
  const extension = node('div', null, { class: 'plugin-assistant' });
  const controls = node('div', null, { class: 'plugin-controls' }), content = node('div', null, { class: 'plugin-panel-content' }), review = node('div', null, { class: 'plugin-review-fallback' });
  let accessBar, stopButton, attachmentMenu, approvalMenu, pointerHeld = false;
  const attachmentChips = node('div', null, { class: 'plugin-attachment-chips', 'aria-label': '本条消息的附件' });
  let attachmentSignature = '';
  const holdPointer = () => { pointerHeld = true; };
  const releasePointer = () => { pointerHeld = false; };
  root.addEventListener('pointerdown', holdPointer);
  document.addEventListener('pointerup', releasePointer);
  document.addEventListener('pointercancel', releasePointer);
  extension.append(controls, content, review);
  const status = node('p', '', { class: 'plugin-status', role: 'status', 'aria-live': 'polite' });
  function notify(error) { status.textContent = error?.message || String(error); status.hidden = false; status.dataset.hostError = 'true'; status.dataset.hostMessage = status.textContent; }
  async function safe(action) { delete status.dataset.hostError; try { return await action(); } catch (error) { notify(error); } }
  const manager = createManager({ registry, host, catalog, safe, notify, openPanel: showExtension,
    openSettings: async id => { await showExtension(id, host.manifest(id).panels?.[0]?.id); controls.querySelector('.plugin-settings')?.removeAttribute('hidden'); }, changed: () => draw(true) });
  const sharedResize = document.getElementById('workspace-sidebar-resize');
  const resize = sharedResize || node('div', null, { class: 'plugin-panel-resize', role: 'separator', tabindex: '0', 'aria-label': '调整侧栏宽度', 'aria-orientation': 'vertical', 'aria-valuemin': '280', 'aria-valuemax': '640' });
  let dragging = false;
  function setWidth(value) {
    const width = Math.round(Math.max(280, Math.min(value, 640, target.innerWidth * .6)));
    root.closest('.word-shell')?.style.setProperty('--ie-sidebar-width', `${width}px`); resize.setAttribute('aria-valuenow', String(width));
  }
  const sidebar = root.closest('.file-sidebar');
  const paneLeft = () => sidebar ? sidebar.getBoundingClientRect().left + sidebar.querySelector('.explorer-activity-bar').getBoundingClientRect().width : root.getBoundingClientRect().left;
  const startDrag = event => { dragging = true; resize.setPointerCapture(event.pointerId); event.preventDefault(); };
  const moveDrag = event => { if (dragging) setWidth(event.clientX - paneLeft()); };
  const endDrag = () => { dragging = false; };
  const keyResize = event => { if (['ArrowLeft', 'ArrowRight'].includes(event.key)) { event.preventDefault(); setWidth((sidebar ? sidebar.getBoundingClientRect().right - paneLeft() : root.clientWidth) + (event.key === 'ArrowRight' ? 20 : -20)); } };
  resize.addEventListener('pointerdown', startDrag); resize.addEventListener('pointermove', moveDrag); resize.addEventListener('keydown', keyResize);
  for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) resize.addEventListener(name, endDrag);
  root.replaceChildren(header, manager.element, extension, status); if (!sharedResize) root.prepend(resize); root.dataset.mounted = 'true';
  function open() { if (target.InfiniteSidebar) target.InfiniteSidebar.open(view === 'manager' ? 'extensions' : 'plugin'); else root.hidden = false; }
  function showManager(navigate = true) { view = 'manager'; if (navigate) open(); draw(); }
  async function showExtension(id, panelId, commandId) {
    if (!panelId) { showManager(); manager.expand(id); return; }
    if (selected !== id || selectedPanel !== panelId) { content.replaceChildren(); review.replaceChildren(); }
    selected = id; selectedPanel = panelId; view = 'extension'; treeReference = null; open(); draw(true);
    await host.openPanel(id, panelId); if (commandId) await host.command(id, commandId); draw();
  }
  function contributions() {
    const rail = document.getElementById('plugin-contributions'); if (!rail) return;
    const items = [...registry.entries].filter(([, entry]) => entry.enabled);
    const signature = items.map(([id, entry]) => `${id}:${entry.package.integrity['plugin.js']}:${JSON.stringify(entry.package.manifest.panels)}`).join('|');
    if (signature !== contributionsSignature) {
      contributionsSignature = signature; rail.replaceChildren();
      for (const [id, entry] of items) {
        const manifest = entry.package.manifest, panels = manifest.panels ?? [];
        for (const panel of panels.length ? panels : [{ id: '', title: manifest.name }]) {
          const el = iconButton(panel.icon || 'puzzle', panels.length > 1 ? `${manifest.name} · ${panel.title}` : manifest.name, () => safe(async () => {
            if (view === 'extension' && selected === id && selectedPanel === panel.id && !root.hidden) { close(); return; }
            const command = manifest.commands?.find(c => c.panel === panel.id && c.locations?.some(p => ['sidebar', 'toolbar'].includes(p)));
            await showExtension(id, panel.id, command?.id);
          }));
          el.className = 'explorer-activity plugin-activity'; el.dataset.plugin = id; el.dataset.panel = panel.id; el.setAttribute('aria-controls', 'plugin-panel'); rail.append(el);
        }
      }
    }
    const activeView = target.InfiniteSidebar?.current() ?? (root.hidden ? 'closed' : view === 'manager' ? 'extensions' : 'plugin');
    for (const el of rail.children) { const active = activeView === 'plugin' && view === 'extension' && el.dataset.plugin === selected && el.dataset.panel === selectedPanel; el.classList.toggle('active', active); el.setAttribute('aria-pressed', String(active)); }
  }
  function drawControls() {
    accessBar?.remove(); stopButton?.remove(); attachmentMenu?.remove(); approvalMenu?.remove(); controls.replaceChildren(); if (!selected || !registry.entries.has(selected)) return;
    const owner = selected, manifest = host.manifest(owner), state = host.state(owner), panel = host.panel(owner, selectedPanel);
    const menu = (title, label, choices, selectedValue, choose) => {
      const el = node('details', null, { class: 'plugin-access-menu' });
      const summary = node('summary', null, { 'aria-label': label, title: label }); summary.append(node('span', title), icon('chevron', 12));
      const options = node('div', null, { class: 'plugin-access-options', role: 'group', 'aria-label': label });
      for (const choice of choices) {
        const btn = button(choice.title, () => { el.open = false; void safe(() => choose(choice.id)); });
        btn.setAttribute('aria-pressed', String(choice.id === selectedValue)); btn.dataset.value = choice.id; options.append(btn);
      }
      el.append(summary, options); return el;
    };
    const modes = panel.modes ?? [{ id: 'read', title: '只读', access: 'read' }];
    const modeRow = menu(host.mode(owner).title.split(' · ')[0], '插件访问模式', modes, host.mode(owner).id, mode => host.configureAccess(owner, { mode, scope: state.scope }));
    modeRow.classList.add('plugin-mode-bar');
    const scope = menu(state.scope === 'document' ? '文档' : '选区', '插件文档访问范围', [{ id: 'selection', title: '仅选区' }, { id: 'document', title: '当前文档' }], state.scope, value => host.configureAccess(owner, { mode: host.mode(owner).id, scope: value }));
    scope.classList.add('plugin-scope-menu');
    accessBar = node('div', null, { class: 'plugin-access-bar' }); accessBar.append(modeRow, scope); controls.append(accessBar);
    attachmentMenu = node('details', null, { class: 'plugin-access-menu plugin-attachment-menu' });
    const attachSummary = node('summary', null, { 'aria-label': '添加附件与上下文', title: '添加附件与上下文' }); attachSummary.append(icon('plus', 17));
    const attachOptions = node('div', null, { class: 'plugin-access-options' });
    const fileInput = input('file'); fileInput.multiple = true; fileInput.hidden = true; fileInput.className = 'plugin-attachment-picker';
    fileInput.accept = 'text/*,.md,.txt,.csv,.json,.rs,.py,.js,.ts,.toml,.yaml,.yml,image/png,image/jpeg,image/webp';
    fileInput.addEventListener('change', () => { const files = [...fileInput.files]; fileInput.value = ''; void importFiles(owner, files); });
    attachOptions.append(button('添加文件或图片…', () => { attachmentMenu.open = false; fileInput.click(); }), button('引用当前选区', () => safe(() => {
      attachmentMenu.open = false; const snapshot = host.editor.snapshot(), { anchor, head } = snapshot.selection;
      const text = snapshot.markdown.slice(Math.min(anchor, head), Math.max(anchor, head)); if (!text) throw new Error('请先在文档中选择要引用的内容');
      host.stageAttachment(owner, { name: `${snapshot.name || '当前文档'} · 选区`, kind: 'text', text });
    })), button('引用当前文档', () => safe(() => { attachmentMenu.open = false; const snapshot = host.editor.snapshot(); host.stageAttachment(owner, { name: snapshot.name || '当前文档', kind: 'text', text: snapshot.markdown }); })));
    attachmentMenu.append(attachSummary, attachOptions, fileInput);
    approvalMenu = menu(state.approval === 'auto' ? '自动批准' : '审阅', '修改批准方式', [
      { id: 'manual', title: '逐次审阅' }, { id: 'auto', title: '自动批准普通修改' },
    ], state.approval, value => host.setApproval(owner, value));
    approvalMenu.classList.add('plugin-approval-menu'); approvalMenu.querySelector('summary').prepend(icon('shield', 13));
    if (!manifest.permissions.includes('document.propose')) approvalMenu.hidden = true;
    controls.append(attachmentMenu, approvalMenu);

    const config = connections.getConfig(manifest), settings = node('section', null, { class: 'plugin-settings', 'aria-label': '连接与插件设置' }); settings.hidden = true;
    const settingsHeader = node('div', null, { class: 'plugin-settings-header' }); settingsHeader.append(node('strong', '连接与设置'), iconButton('close', '关闭设置', () => { settings.hidden = true; })); settings.append(settingsHeader);
    if (connections.warning) settings.append(node('p', connections.warning, { class: 'plugin-tone-error' }));
    const settingInputs = new Map(), baseInputs = new Map(), keyInputs = new Map();
    for (const spec of manifest.settings ?? []) {
      const el = spec.type === 'select' ? node('select') : input(spec.type === 'boolean' ? 'checkbox' : 'text');
      if (spec.type === 'select') for (const option of spec.options) el.append(node('option', option, { value: option }));
      if (spec.type === 'boolean') el.checked = config.settings[spec.id]; else el.value = config.settings[spec.id];
      el.dataset.setting = spec.id; settingInputs.set(spec.id, { el, spec }); settings.append(field(spec.title, el));
    }
    for (const connection of manifest.connections ?? []) {
      const base = input('url', config.bases[connection.id]); base.dataset.connection = connection.id; baseInputs.set(connection.id, base);
      const key = input('password'); key.placeholder = connections.hasKey(owner, connection.id) ? '已保存；留空保留当前密钥' : '输入密钥或粘贴连接 JSON'; key.dataset.private = 'true'; keyInputs.set(connection.id, key);
      key.addEventListener('paste', event => {
        const value = event.clipboardData?.getData('text')?.trim(); if (!value?.startsWith('{')) return;
        try {
          const imported = JSON.parse(value); if (imported._type !== 'newapi_channel_conn' || typeof imported.key !== 'string' || typeof imported.url !== 'string') return;
          const url = new URL(imported.url); if (url.pathname === '/') url.pathname = new URL(connection.defaultBase).pathname;
          event.preventDefault(); base.value = url.href.replace(/\/+$/, ''); key.value = imported.key;
        } catch { /* Ordinary text paste remains available. */ }
      });
      settings.append(field(`${connection.title} · 地址`, base), field('API 密钥', key));
    }
    if (settingInputs.size || baseInputs.size) settings.append(button('保存设置', () => safe(async () => {
      const next = { settings: {}, bases: {} }, secrets = {};
      for (const [id, { el, spec }] of settingInputs) next.settings[id] = spec.type === 'boolean' ? el.checked : el.value;
      for (const [id, el] of baseInputs) next.bases[id] = el.value.trim();
      for (const [id, el] of keyInputs) if (el.value.trim()) secrets[id] = el.value;
      await connections.configure(manifest, next, secrets);
      for (const el of keyInputs.values()) el.value = '';
      host.deactivate(owner); await host.activate(owner); host.state(owner).notice = '设置已保存'; treeReference = null; draw(true);
    })));
    if (keyInputs.size) settings.append(button('删除已保存的密钥', () => safe(async () => {
      host.deactivate(owner); await connections.clearSaved(manifest); await host.activate(owner); host.state(owner).notice = '已保存的密钥已删除'; treeReference = null; draw(true);
    })));
    controls.append(settings);
    stopButton = button('', () => safe(async () => {
      host.deactivate(owner); await host.activate(owner); host.state(owner).notice = '任务已停止'; treeReference = null; draw();
    })); stopButton.append(icon('stop', 14), node('span', '停止任务', { class: 'plugin-visually-hidden' }));
    stopButton.setAttribute('aria-label', '停止任务'); stopButton.title = '停止任务'; stopButton.className = 'plugin-stop plugin-submit'; stopButton.hidden = true; accessBar.append(stopButton);
  }
  async function importFiles(owner, files) {
    const generation = host.state(owner).generation;
    for (const file of files) {
      try { const value = await readAttachment(file, target); if (host.state(owner).generation !== generation) return; host.stageAttachment(owner, value); }
      catch (error) { if (selected === owner) notify(error); }
    }
  }
  const pasteAttachments = event => {
    const files = [...(event.clipboardData?.files || [])];
    if (selected && files.length && event.target.closest('.plugin-node-composer')) { event.preventDefault(); void importFiles(selected, files); }
  };
  root.addEventListener('paste', pasteAttachments);
  function drawAttachments(owner, state, composer) {
    if (!composer) { attachmentChips.remove(); return; }
    const signature = owner + ':' + state.attachments.pending.map(item => item.id).join(',');
    if (signature !== attachmentSignature) {
      attachmentSignature = signature; attachmentChips.replaceChildren();
      for (const item of state.attachments.pending) {
        const chip = node('div', null, { class: 'plugin-attachment-chip', title: item.name });
        if (item.kind === 'image') chip.append(node('img', null, { src: item.url, alt: item.name })); else chip.append(icon('file', 14));
        chip.append(node('span', item.name), iconButton('close', `移除附件 ${item.name}`, () => { state.attachments.remove(item.id); host.changed(); })); attachmentChips.append(chip);
      }
    }
    if (attachmentChips.parentNode !== composer) composer.prepend(attachmentChips);
    attachmentChips.hidden = !state.attachments.pending.length;
    content.querySelector('.plugin-extension-content')?._setContextCount?.(state.attachments.pending.length);
  }
  const drawReview = createReviewRenderer(review, host, safe, () => content.querySelectorAll('[data-change-set]'));
  function draw(force = false) {
    if (disposed) return;
    if (view === 'extension' && (!selected || !registry.entries.get(selected)?.enabled)) { view = 'manager'; selected = null; selectedPanel = null; content.replaceChildren(); review.replaceChildren(); open(); }
    newSession.hidden = settingsToggle.hidden = view !== 'extension'; refresh.hidden = view !== 'manager';
    contributions(); manager.element.hidden = view !== 'manager'; extension.hidden = view !== 'extension';
    if (view === 'manager') {
      heading.textContent = '插件管理'; delete root.dataset.runtime; manager.draw();
      if (host.lastNotice !== noticeReference) { noticeReference = host.lastNotice; if (noticeReference && registry.entries.has(noticeReference.id)) notify(noticeReference.message); }
      return;
    }
    const state = host.state(selected); root.dataset.runtime = state.status; heading.textContent = host.manifest(selected).name;
    const credentials = (host.manifest(selected).connections ?? []).map(c => connections.hasKey(selected, c.id)).join(',');
    const signature = `${selected}:${selectedPanel}:${state.mode}:${state.scope}:${state.status}:${credentials}`;
    if (force || controls.dataset.signature !== signature) { drawControls(); controls.dataset.signature = signature; }
    if (approvalMenu) {
      approvalMenu.querySelector('summary span').textContent = state.approval === 'auto' ? '自动批准' : '审阅';
      for (const option of approvalMenu.querySelectorAll('button[data-value]')) option.setAttribute('aria-pressed', String(option.dataset.value === state.approval));
    }
    const tree = state.trees.get(selectedPanel), oldTimeline = content.querySelector('.plugin-node-timeline'), scrollTop = oldTimeline?.scrollTop || 0;
    const selection = document.getSelection?.();
    const readingSelection = selection && !selection.isCollapsed && oldTimeline?.contains(selection.anchorNode);
    const follow = !pointerHeld && !readingSelection && (!oldTimeline || oldTimeline.scrollHeight - scrollTop - oldTimeline.clientHeight < 64);
    if ((tree !== treeReference || force) && !content.querySelector('[data-composing="true"]')) {
      const owner = selected; treeReference = tree;
      if (tree) {
        const next = renderTree(tree, async (action, payload) => {
          delete status.dataset.hostError;
          const generation = state.generation;
          try {
            const submit = tree.type === 'conversation' && tree.children[1].children.some(item => item.type === 'row' ? item.children.some(child => child.shortcut && child.action === action) : item.shortcut && item.action === action);
            if (submit && state.attachments.pending.length) payload.context = host.captureAttachments(owner);
            await host.invoke(owner, 'action', action, payload);
          }
          catch (error) { if (state.generation === generation) notify(error); }
        }, content, { attachments: token => state.attachments.read(token), openAttachment: item => attachmentViewer.open(item) }); if (content.firstChild !== next) content.replaceChildren(next); next.restoreFocus();
      } else if (!content.firstChild || state.status === 'faulted') {
        content.replaceChildren(node('p', state.status === 'activating' ? '正在加载…' : '加载失败。', { class: 'plugin-load-message' }));
        if (state.status === 'faulted') content.append(button('重试加载', () => safe(() => host.openPanel(owner, selectedPanel))));
      }
    }
    content.inert = state.status === 'activating' || state.status === 'inactive';
    const composer = content.querySelector('.plugin-node-composer'), timeline = content.querySelector('.plugin-node-timeline');
    if (attachmentMenu) attachmentMenu.hidden = !composer;
    extension.classList.toggle('plugin-conversation-layout', !!composer);
    if (composer && accessBar) {
      const row = composer.querySelector('.plugin-node-row');
      if (row) {
        if (accessBar.parentNode !== row) row.prepend(accessBar);
        if (attachmentMenu.parentNode !== row) row.prepend(attachmentMenu);
        if (approvalMenu.parentNode !== row) accessBar.after(approvalMenu);
        const modelText = row.querySelector(':scope > .plugin-node-text');
        if (modelText) {
          const modelChip = button(modelText.textContent, () => { const settings = controls.querySelector('.plugin-settings'); settings.hidden = false; settings.querySelector('input')?.focus(); });
          modelChip.className = 'plugin-model-chip'; modelChip.title = `模型：${modelText.textContent} · 点击配置`;
          const existing = row.querySelector('.plugin-model-chip');
          if (existing) { existing.textContent = modelText.textContent; existing.title = modelChip.title; } else modelText.after(modelChip);
          modelText.hidden = true;
        }
        if (stopButton.parentNode !== row) row.append(stopButton);
        const send = row.querySelector('[data-action]'); if (send) send.hidden = false;
      }
    }
    else if (accessBar && accessBar.parentNode !== controls) controls.prepend(accessBar);
    if (stopButton) stopButton.hidden = !state.pending;
    drawAttachments(selected, state, composer);
    drawReview(selected, state); if (timeline && review.parentNode !== timeline) timeline.append(review); else if (!timeline && review.parentNode !== extension) extension.append(review);
    if (timeline) timeline.scrollTop = follow ? timeline.scrollHeight : scrollTop;
    status.hidden = !!composer && !status.dataset.hostError;
    status.textContent = status.dataset.hostError ? status.dataset.hostMessage : state.notice || (state.status === 'active' ? state.pending ? '正在处理…' : '就绪' : state.status === 'activating' ? '正在加载…' : '加载失败，请重试');
  }
  const schedule = () => { if (!scheduled && !disposed) { scheduled = true; queueMicrotask(() => { scheduled = false; draw(); }); } };
  const beforeChange = registry.beforeChange;
  registry.beforeChange = id => {
    beforeChange(id); if (selected === id) attachmentViewer.close(); if (selected === id) { for (const password of controls.querySelectorAll('input[type="password"]')) password.value = ''; content.replaceChildren(); review.replaceChildren(); treeReference = null; }
  };
  host.changed = schedule; registry.changed = schedule;
  const click = event => {
    for (const menu of root.querySelectorAll('.plugin-access-menu[open]')) if (!menu.contains(event.target)) menu.open = false;
    if (event.target.closest('#open-plugins')) { showManager(!target.InfiniteSidebar); }
  };
  const sidebarChanged = event => { if (event.detail === 'extensions') showManager(false); else contributions(); };
  const sidebarReady = () => contributions();
  const escape = event => { if (event.key !== 'Escape') return; const menu = root.querySelector('.plugin-access-menu[open]'); if (menu) { menu.open = false; event.stopPropagation(); return; } const settings = controls.querySelector('.plugin-settings:not([hidden])'); if (settings) { settings.hidden = true; event.stopPropagation(); } else close(); };
  document.addEventListener('click', click); document.addEventListener('infinite:sidebar-changed', sidebarChanged); document.addEventListener('infinite:sidebar-ready', sidebarReady); root.addEventListener('keydown', escape);
  root.addEventListener('compositionend', schedule);
  draw(true);
  return { draw: () => draw(true), dispose() {
    disposed = true; attachmentViewer.dispose(); host.dispose(); onDispose?.(); document.removeEventListener('click', click); document.removeEventListener('infinite:sidebar-changed', sidebarChanged); document.removeEventListener('infinite:sidebar-ready', sidebarReady); root.removeEventListener('keydown', escape);
    root.removeEventListener('compositionend', schedule); root.removeEventListener('paste', pasteAttachments);
    root.removeEventListener('pointerdown', holdPointer); document.removeEventListener('pointerup', releasePointer); document.removeEventListener('pointercancel', releasePointer);
    resize.removeEventListener('pointerdown', startDrag); resize.removeEventListener('pointermove', moveDrag); resize.removeEventListener('keydown', keyResize);
    for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) resize.removeEventListener(name, endDrag);
    root.replaceChildren(); delete root.dataset.mounted; document.getElementById('plugin-contributions')?.replaceChildren(); if (!target.InfiniteSidebar) root.hidden = true;
  } };
}
