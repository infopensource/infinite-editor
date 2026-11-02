import { createChangeDiff } from './diff_view.js';
const el = (tag, text, attrs = {}) => { const node = document.createElement(tag); if (text != null) node.textContent = text; for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value); return node; };
const btn = (text, action) => { const node = el('button', text, { type: 'button' }); node.addEventListener('click', action); return node; };
export function installChangeSurface(target, store) {
  if (store.surfaceInstalled || !target.document) return; store.surfaceInstalled = true;
  let launcher, panel, content, select, previous, next, revert, label, signature, revealed = 0;
  const safe = action => { try { action(); } catch (error) { if (label) label.textContent = error.message; } };
  function draw() {
    const records = store.list();
    if (!records.length) { launcher?.remove(); panel?.remove(); launcher = panel = null; signature = null; return; }
    const parent = document.querySelector('.document-workspace') || document.body;
    if (!launcher || !launcher.isConnected) {
      launcher = btn('', () => { if (store.open) store.hide(); else store.show(store.active || records.at(-1).id); }); launcher.className = 'editor-changes-toggle'; launcher.setAttribute('aria-label', '文档修改记录'); parent.append(launcher);
    }
    launcher.textContent = `修改 ${records.length}`; launcher.setAttribute('aria-pressed', String(store.open));
    if (!store.open) { if (panel) panel.hidden = true; return; }
    const record = store.get(store.active); if (!record) return;
    if (!panel || !panel.isConnected) {
      panel = el('aside', null, { class: 'editor-changes-inspector', 'aria-label': '正文修改对比' });
      const header = el('header'); select = el('select', null, { 'aria-label': '选择修改记录' }); select.addEventListener('change', () => store.show(select.value));
      header.append(select, btn('×', () => store.hide())); panel.append(header);
      const tools = el('div', null, { class: 'editor-changes-tools' }); label = el('span'); previous = btn('↑', () => store.show(recordId(), store.hunk - 1)); next = btn('↓', () => store.show(recordId(), store.hunk + 1)); revert = btn('撤销本次', () => safe(() => store.revert(recordId()))); tools.append(label, previous, next, revert); panel.append(tools);
      content = el('div', null, { class: 'editor-changes-content' }); panel.append(content); parent.append(panel); signature = null;
    }
    panel.hidden = false;
    panel.style.maxWidth = `${Math.max(240, (document.querySelector('.editor-surface')?.clientWidth || parent.clientWidth) - 24)}px`;
    if (store.reveal !== revealed) {
      revealed = store.reveal; const id = store.active, hunk = store.hunk;
      (target.requestAnimationFrame || (fn => setTimeout(fn, 0)))(() => {
        const marker = [...document.querySelectorAll(`.editor-change-marker[data-change-id="${id}"][data-hunk="${hunk}"]`)].find(node => node.getClientRects().length);
        marker?.scrollIntoView({ block: 'center', inline: 'nearest' });
      });
    }
    const choices = records.map(item => `${item.id}:${item.summary}`).join('|');
    if (select.dataset.choices !== choices) { select.replaceChildren(...records.map(item => el('option', item.summary || item.document, { value: item.id }))); select.dataset.choices = choices; }
    select.value = record.id; label.textContent = `${store.hunk + 1} / ${record.edits.length}`; previous.disabled = store.hunk === 0; next.disabled = store.hunk >= record.edits.length - 1;
    revert.hidden = record.status !== 'applied'; revert.disabled = record.locations.some(range => !range);
    const key = `${record.id}:${store.hunk}`;
    if (signature !== key) { signature = key; content.replaceChildren(createChangeDiff(record.edits[store.hunk])); }
  }
  const recordId = () => store.active;
  store.listeners.add(draw);
  target.InfiniteChanges = Object.freeze({
    version: 1,
    list: () => store.list(), get: id => store.get(id),
    show: (id, hunk = 0) => store.show(id, hunk), hide: () => store.hide(),
    record: (snapshot, spec) => store.record(snapshot, spec),
    revert: id => store.revert(id),
  });
}
