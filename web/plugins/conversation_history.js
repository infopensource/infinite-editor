import { button, node } from './ui.js';
import { icon } from './icons.js';

// The compact history control is independent of the live transcript, keeping
// search, rename and confirmation inputs stable as model deltas arrive.
export function createConversationHistoryMenu({ getHistory, select, manage, safe }) {
  const element = node('details', null, { class: 'plugin-history-menu' });
  const summary = node('summary', null, { title: '管理会话', 'aria-label': '管理会话' });
  summary.append(icon('list', 16));
  const surface = node('div', null, { class: 'plugin-history-surface' });
  const search = node('input', null, { type: 'search', placeholder: '搜索会话内容', 'aria-label': '搜索会话内容' });
  const archived = node('input', null, { type: 'checkbox', 'aria-label': '显示已归档会话' });
  const archiveLabel = node('label', '显示已归档', { class: 'plugin-history-archive-toggle' });
  archiveLabel.prepend(archived);
  const list = node('div', null, { class: 'plugin-history-list' });
  const editor = node('div', null, { class: 'plugin-history-editor' });
  const note = node('p', '', { class: 'plugin-history-note', role: 'status' });
  surface.append(search, archiveLabel, list, editor, note); element.append(summary, surface);
  let selection = null, pending = null, signature = '';
  function renderEditor() {
    editor.replaceChildren();
    if (!pending) return;
    const { action, id, title } = pending;
    if (action === 'rename') {
      const input = node('input', null, { type: 'text', 'aria-label': '会话名称', maxlength: 80 });
      input.value = title;
      editor.append(input, button('保存名称', () => safe(async () => {
        await manage(action, id, input.value);
        pending = null; refresh(true);
      })));
      input.focus(); input.select();
      input.addEventListener('keydown', event => { if (event.key === 'Enter') editor.querySelector('button')?.click(); });
    } else {
      let info;
      try { info = getHistory()?.changeInfo?.(id); } catch { /* Busy or legacy plugin. */ }
      const message = `永久删除“${title}”？` +
        (info?.ids.length ? `涉及 ${info.ids.length} 组正文修改。` : '') +
        (info?.effects.length ? `另有 ${info.effects.length} 次文件或主题操作须单独处理。` : '') +
        (info?.unknown ? '部分历史修改记录不完整，不能自动撤销。' : '');
      editor.append(node('p', message), button(info?.ids.length ? '保留修改并删除会话' : '确认删除会话', () => safe(async () => {
        await manage(action, id); pending = null; selection = null; refresh(true);
      })));
      if (info?.ids.length && !info.unknown) editor.append(button('撤销正文修改并删除会话', () => safe(async () => {
        await manage('delete-undo', id); pending = null; selection = null; refresh(true);
      })));
    }
    editor.append(button('取消', () => { pending = null; renderEditor(); }));
  }
  function refresh(force = false) {
    const history = getHistory();
    const options = history?.options || [];
    if (!history) { list.replaceChildren(); signature = ''; return; }
    const matches = history.search?.(search.value, archived.checked) || options.filter(item => (archived.checked || !item.archived) && item.title.toLowerCase().includes(search.value.toLowerCase()));
    const nextSignature = JSON.stringify([history.id, matches.map(({ id, title, pinned, archived }) => [id, title, pinned, archived])]);
    if (!force && signature === nextSignature) return;
    signature = nextSignature;
    list.replaceChildren();
    for (const item of matches) {
      const row = node('div', null, { class: 'plugin-history-row' });
      const title = button(`${item.pinned ? '★ ' : ''}${item.title}${item.archived ? '（已归档）' : ''}`, () => safe(async () => { await select(item.id); element.open = false; }));
      title.className = 'plugin-history-title'; title.title = item.title;
      title.setAttribute('aria-current', item.id === history.id ? 'true' : 'false');
      const more = button('···', () => { selection = selection === item.id ? null : item.id; pending = null; renderEditor(); refresh(true); });
      more.setAttribute('aria-label', `管理 ${item.title}`); more.title = '会话操作';
      row.append(title, more);
      if (selection === item.id) {
        const actions = node('div', null, { class: 'plugin-history-row-actions' });
        const invoke = (action, label) => button(label, () => safe(async () => { await manage(action, item.id); selection = null; refresh(true); }));
        actions.append(button('重命名', () => { pending = { ...item, action: 'rename' }; renderEditor(); }),
          invoke('pin', item.pinned ? '取消置顶' : '置顶'), invoke('fork', '创建分支'),
          invoke('archive', item.archived ? '取消归档' : '归档'),
          button('删除', () => { pending = { ...item, action: 'delete' }; renderEditor(); }));
        row.append(actions);
      }
      list.append(row);
    }
    note.textContent = matches.length ? `${matches.length} 个会话` : '没有匹配的会话';
    if (pending && !options.some(item => item.id === pending.id)) { pending = null; renderEditor(); }
  }
  search.addEventListener('input', () => refresh(true));
  archived.addEventListener('change', () => refresh(true));
  element.addEventListener('toggle', () => { if (element.open) { refresh(true); search.focus(); } });
  return { element, refresh };
}
