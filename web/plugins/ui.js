import { fields, text, LIMITS, fail } from './manifest.js';
import { renderMessageMarkdown } from './markdown.js';
import { renderAttachmentGallery } from './attachment_view.js';
import { icon } from './icons.js';
const TYPES = ['stack', 'row', 'text', 'heading', 'pre', 'button', 'textarea', 'input', 'select', 'details', 'conversation', 'timeline', 'message', 'activity', 'composer', 'notice', 'changes'];
const CONTAINERS = ['stack', 'row', 'details', 'conversation', 'timeline', 'composer', 'notice', 'message'];
export function validateTree(tree) {
  let count = 0, size = 0; const ids = new Set();
  const visit = (item, depth) => {
    fields(item, ['type', 'text', 'children', 'id', 'action', 'value', 'placeholder', 'options', 'label', 'rows', 'open', 'tone', 'disabled', 'shortcut', 'role', 'status', 'resetKey', 'attachmentContext']);
    if (!TYPES.includes(item.type) || ++count > LIMITS.uiNodes || depth > 12) fail('插件界面结构无效或过大');
    for (const name of ['text', 'value', 'placeholder', 'label']) if (item[name] != null && (typeof item[name] !== 'string' || (size += item[name].length) > 120000)) fail('插件界面文本过大');
    if (item.id != null) {
      if (!/^[a-z][a-z0-9-]{0,47}$/.test(item.id) || ids.has(item.id)) fail('插件界面控件标识无效或重复');
      ids.add(item.id);
    }
    if (['input', 'textarea', 'select'].includes(item.type) && !item.id) fail('输入控件需要标识');
    if (item.type === 'button' && !/^[a-z][a-z0-9-]{0,47}$/.test(item.action)) fail('按钮操作无效');
    if (item.rows != null && (!Number.isInteger(item.rows) || item.rows < 2 || item.rows > 10)) fail('输入框行数无效');
    for (const name of ['open', 'disabled']) if (item[name] != null && typeof item[name] !== 'boolean') fail('界面布尔属性无效');
    if (item.tone != null && !['muted', 'error', 'success'].includes(item.tone)) fail('未知界面文本样式');
    if (item.shortcut != null && (item.type !== 'button' || !['mod-enter', 'enter'].includes(item.shortcut))) fail('未知快捷键');
    if (item.role != null && (item.type !== 'message' || !['user', 'assistant', 'system'].includes(item.role))) fail('无效消息角色');
    if (item.status != null && (item.type !== 'activity' || !['running', 'complete', 'error', 'pending'].includes(item.status))) fail('无效执行状态');
    if (item.resetKey != null && (!['textarea', 'input', 'select'].includes(item.type) || typeof item.resetKey !== 'string' || item.resetKey.length > 80)) fail('无效输入重置标识');
    if (item.attachmentContext != null && (item.type !== 'message' || !/^[a-f0-9]{32}$/.test(item.attachmentContext))) fail('附件上下文标识无效');
    if (item.type === 'changes' && !/^[a-f0-9]{32}$/.test(item.value || '')) fail('修改记录标识无效');
    if (item.options != null) {
      if (item.type !== 'select' || !Array.isArray(item.options) || item.options.length > 100) fail('下拉选项无效');
      for (const option of item.options) { fields(option, ['value', 'label']); if (!text(option.value, 200) || !text(option.label, 200)) fail('下拉选项无效'); }
    }
    if (item.children != null) { if (!CONTAINERS.includes(item.type) || !Array.isArray(item.children)) fail('无效界面子节点'); for (const child of item.children) visit(child, depth + 1); }
    if (item.type === 'conversation' && (depth !== 0 || item.children?.length !== 2 || item.children[0].type !== 'timeline' || item.children[1].type !== 'composer')) fail('对话需要时间线和输入区');
    if (['timeline', 'composer'].includes(item.type) && depth !== 1) fail('时间线和输入区必须位于对话根节点');
  };
  visit(tree, 0); return structuredClone(tree);
}
export function node(tag, textContent, attrs = {}) {
  const element = document.createElement(tag); if (textContent != null) element.textContent = textContent;
  for (const [key, value] of Object.entries(attrs)) element.setAttribute(key, String(value));
  return element;
}
export function button(title, action) {
  const element = node('button', title, { type: 'button' }); element.addEventListener('click', action); return element;
}
export function field(title, control) { const label = node('label', null, { class: 'plugin-field' }); label.append(node('span', title), control); return label; }
// Keep live controls in place. Streaming must never detach a pressed button,
// an IME composition, a selection, or an open disclosure/menu.
export function renderTree(tree, onAction, previous, options = {}) {
  const root = previous?.matches?.('.plugin-extension-content') ? previous : previous?.querySelector('.plugin-extension-content');
  if (root?._updatePluginTree) { root._updatePluginTree(tree, onAction, options); return root; }
  const container = node('div', null, { class: 'plugin-extension-content' });
  let contextCount = 0;
  let currentTree, currentOptions, callback, focus, controls = new Map(), oldControls = new Map(), claimed = new Set(), removals = [], shortcut;
  const resize = control => { if (control.tagName === 'TEXTAREA' && control.closest('.plugin-node-composer')) { control.style.height = '0px'; control.style.height = `${Math.max(44, Math.min(144, control.scrollHeight))}px`; } };
  const syncSubmit = () => { if (currentTree.type === 'conversation' && shortcut) shortcut.button.disabled = shortcut.disabled || contextCount === 0 && ![...controls.values()].some(control => control.tagName === 'TEXTAREA' && control.closest('.plugin-node-composer') && control.value.trim()); };
  const dispatch = (action, target) => {
    const values = Object.create(null);
    for (const [id, control] of controls) values[id] = control.value.slice(0, 12000);
    callback(action, { values, ...(target != null ? { target } : {}) });
  };
  const key = (item, index) => item.id ? `id:${item.id}` : `${item.type}:${item.role || ''}:${index}`;
  function children(parent, items) {
    // Trusted host UI (review cards, access controls) shares these containers.
    // New guest children belong before the stable end marker, never after a
    // review card that the user may currently be reading or pressing.
    if (!parent._pluginEnd) { parent._pluginEnd = document.createComment('plugin-content-end'); parent.append(parent._pluginEnd); }
    const old = parent._pluginChildren || new Map(), next = new Map();
    for (const [index, item] of items.entries()) {
      const id = key(item, index), prior = old.get(id);
      const element = patch(prior?._pluginType === item.type ? prior : null, item);
      next.set(id, element);
    }
    const managed = new Set([...old.values(), ...next.values()]);
    let anchor = [...parent.childNodes].find(element => managed.has(element)) || parent._pluginEnd;
    for (const element of next.values()) {
      if (element !== anchor) parent.insertBefore(element, anchor);
      anchor = element.nextSibling;
      while (anchor && anchor !== parent._pluginEnd && !managed.has(anchor)) anchor = anchor.nextSibling;
    }
    for (const element of old.values()) if (![...next.values()].includes(element)) removals.push(element);
    parent._pluginChildren = next;
  }
  function patch(existing, item) {
    const input = ['input', 'textarea', 'select'].includes(item.type);
    if (existing?._pluginControl) existing = existing._pluginControl;
    if (!existing && input && oldControls.get(item.id)?._pluginType === item.type) existing = oldControls.get(item.id);
    const fresh = !existing; let element = existing;
    if (!element) {
      const tag = input ? item.type : { button: 'button', heading: 'strong', text: 'p', pre: 'pre', details: 'details', message: 'article' }[item.type] || 'div';
      element = node(tag); element._pluginType = item.type;
      if (input) {
        if (item.type === 'input') element.type = 'text';
        element.addEventListener('input', () => { resize(element); syncSubmit(); });
        element.addEventListener('compositionstart', () => { element.dataset.composing = 'true'; });
        element.addEventListener('compositionend', () => { delete element.dataset.composing; syncSubmit(); });
      } else if (item.type === 'button') {
        element.type = 'button'; element.addEventListener('click', () => dispatch(element._pluginItem.action, element._pluginItem.value));
      } else if (item.type === 'details') {
        element._pluginStart = node('summary'); element.append(element._pluginStart); element.open = item.open === true;
      }
    }
    claimed.add(element);
    const prior = element._pluginItem; element._pluginItem = item;
    if (item.id) element.dataset.uiId = item.id;
    if (input) {
      element.dataset.field = item.id; element.setAttribute('aria-label', item.label || item.id);
      if (item.type === 'select' && JSON.stringify(prior?.options) !== JSON.stringify(item.options)) element.replaceChildren(...(item.options || []).map(option => node('option', option.label, { value: option.value })));
      if (fresh || prior?.resetKey !== item.resetKey) {
        // A reset requested during composition is delivered on the next render.
        if (!element.dataset.composing) element.value = item.value || '';
      }
      element.dataset.resetKey = item.resetKey || '';
      element.placeholder = item.placeholder || ''; element.disabled = item.disabled === true;
      if (item.type === 'textarea') { element.rows = item.rows || 4; element.maxLength = 12000; }
      controls.set(item.id, element);
      if (item.label) {
        const wrapper = element._pluginWrapper || field(item.label, element);
        element._pluginWrapper = wrapper; wrapper._pluginControl = element; wrapper._pluginType = item.type;
        if (element.parentNode !== wrapper) wrapper.append(element);
        wrapper.firstChild.textContent = item.label; claimed.add(wrapper);
        return wrapper;
      }
    } else if (item.type === 'button') {
      element.dataset.action = item.action; element.disabled = item.disabled === true;
      element.classList.toggle('plugin-submit', !!item.shortcut && currentTree.type === 'conversation');
      if (item.shortcut) {
        shortcut = { action: item.action, kind: item.shortcut, button: element, disabled: item.disabled === true };
        element.setAttribute('aria-label', item.text || '发送'); element.title = `${item.text || '发送'}（Enter，Shift+Enter 换行）`;
        if (fresh || prior?.text !== item.text) element.replaceChildren(icon('send', 16), node('span', item.text || '发送', { class: 'plugin-visually-hidden' }));
      } else if (fresh || prior?.text !== item.text) element.textContent = item.text || '操作';
    } else {
      element.className = `plugin-node-${item.type}${item.tone ? ` plugin-tone-${item.tone}` : ''}`;
      if (item.type === 'changes') element.dataset.changeSet = item.value;
      if (item.type === 'details') element._pluginStart.textContent = item.text || '详情';
      else if (item.type === 'notice') {
        element.setAttribute('role', item.tone === 'error' ? 'alert' : 'status');
        if (fresh || prior?.text !== item.text || prior?.label !== item.label) {
          const heading = node('strong', item.label || ''), description = node('p', item.text || '');
          element._pluginStart?.remove(); element._pluginHeading?.remove();
          element._pluginHeading = heading; element._pluginStart = description; element.prepend(heading, description);
        }
      } else if (item.type === 'message') {
        element.dataset.role = item.role || 'assistant';
        if (fresh || prior?.text !== item.text || prior?.role !== item.role || prior?.attachmentContext !== item.attachmentContext) {
          for (const priorBody of element._pluginMessageBody || []) priorBody.remove();
          const body = [node('small', { user: '你', assistant: '助手', system: '上下文' }[item.role || 'assistant']), item.role === 'assistant' || !item.role ? renderMessageMarkdown(item.text || '') : node('div', item.text)];
          if (item.attachmentContext) {
            let files = []; try { files = currentOptions.attachments?.(item.attachmentContext) || []; } catch { /* Expired/revoked contexts never resolve to URLs. */ }
            if (files.length) body.push(renderAttachmentGallery(files, file => currentOptions.openAttachment?.(file)));
          }
          element._pluginMessageBody = body;
          element.prepend(...body);
        }
      } else if (item.type !== 'changes' && !CONTAINERS.includes(item.type) && (fresh || prior?.text !== item.text)) element.textContent = item.text || '';
      if (item.type === 'timeline') { element.tabIndex = 0; element.setAttribute('aria-label', '对话与执行记录'); }
      if (item.type === 'activity') { element.dataset.status = item.status || 'complete'; element.setAttribute('role', 'status'); }
      if (CONTAINERS.includes(item.type)) children(element, item.children || []);
    }
    return element;
  }
  container._updatePluginTree = (value, action, nextOptions = {}) => {
    const active = document.activeElement; focus = container.contains(active) ? { element: active, start: active.selectionStart, end: active.selectionEnd } : null;
    currentTree = value; currentOptions = nextOptions; callback = action; oldControls = controls; controls = new Map(); claimed = new Set(); removals = []; shortcut = null;
    children(container, [value]); for (const element of removals) if (!claimed.has(element)) element.remove(); syncSubmit();
  };
  container.addEventListener('keydown', event => {
    if (!shortcut || shortcut.button.disabled || event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.repeat || event.key !== 'Enter' || event.shiftKey || event.altKey) return;
    if (shortcut.kind === 'mod-enter' ? event.ctrlKey || event.metaKey : event.target.tagName === 'TEXTAREA' && (currentTree.type !== 'conversation' || event.target.closest('.plugin-node-composer'))) { event.preventDefault(); dispatch(shortcut.action); }
  });
  container._setContextCount = count => { contextCount = count; syncSubmit(); };
  container.restoreFocus = () => { for (const control of controls.values()) resize(control); if (focus?.element.isConnected && document.activeElement !== focus.element) { focus.element.focus({ preventScroll: true }); if (focus.start != null && focus.element.tagName !== 'SELECT') focus.element.setSelectionRange(focus.start, focus.end); } };
  container._updatePluginTree(tree, onAction, options);
  return container;
}
