import { createChangeDiff, diffLines } from './changes/diff_view.js';

function element(tag, text, className) {
  const el = document.createElement(tag);
  if (text != null) el.textContent = text;
  if (className) el.className = className;
  return el;
}
function button(label, action) {
  const el = element('button', label);
  el.type = 'button';
  el.onclick = action;
  return el;
}

// Each contiguous group of +/- lines is independently reversible.
export function hunks(before, after) {
  const lines = before ? before.split('\n') : [];
  const groups = [];
  let index = 0, group;
  for (const line of diffLines(before, after)) {
    if (line.type === 'context') { index++; group = null; continue; }
    if (!group) {
      group = { start: index, count: 0, insert: [] };
      groups.push(group);
    }
    if (line.type === 'remove') { index++; group.count++; }
    else group.insert.push(line.text);
  }
  return groups.map(({ start, count, insert }) => ({
    label: '第 ' + (start + 1) + ' 行 · −' + count + ' ＋' + insert.length,
    apply: () => [...lines.slice(0, start), ...insert, ...lines.slice(start + count)].join('\n'),
  }));
}

export function historyDialog({ history, current, restore, persist, clear, portable }) {
  const dialog = element('dialog', null, 'document-history');
  dialog.setAttribute('aria-label', '文档历史');
  const top = element('header'), list = element('nav'), main = element('section');
  const search = element('input');
  search.placeholder = '搜索版本名称或时间';
  search.type = 'search';
  const close = () => dialog.close();
  const clearButton = button('清除历史', () => {
    if (clearButton.textContent !== '确认清除') { clearButton.textContent = '确认清除'; return; }
    clear();
    close();
  });
  top.append(element('strong', '文档历史'), search, clearButton, button('关闭', close));
  const notice = element('p', history.recovery ? '发现未保存的草稿，可预览后恢复。'
    : history.detached ? '文件内容已变化，旧历史仅供对比和手动恢复。'
    : '选择版本与当前内容对比。恢复会生成一次可撤销的修改。');
  dialog.append(top, list, main, notice);
  const parents = new Map();
  for (const node of history.nodes.values()) parents.set(node.parent, (parents.get(node.parent) || 0) + 1);
  function draw(id) {
    const node = history.nodes.get(id);
    const { doc, furniture } = history.snapshot(id);
    const body = doc.toString();
    for (const item of list.children) item.setAttribute('aria-current', String(Number(item.dataset.id) === id));
    const name = element('input');
    name.placeholder = '版本名称';
    name.maxLength = 80;
    name.value = node.name || '';
    const tools = element('div', null, 'version-tools');
    tools.append(name, button('命名', () => {
      node.name = name.value.trim();
      persist();
      populate();
      draw(id);
    }));
    const full = button('恢复此版本', () => { if (restore(body, furniture, node.after, id)) close(); });
    full.disabled = id === history.head;
    tools.append(full);
    const parts = hunks(current, body);
    if (parts.length) {
      const select = element('select');
      select.setAttribute('aria-label', '选择差异段');
      for (const part of parts) select.append(element('option', part.label));
      tools.append(select, button('仅恢复此段', () => { if (restore(parts[select.selectedIndex].apply(), null, null, id)) close(); }));
    }
    main.replaceChildren(tools, createChangeDiff({ before: current, insert: body }));
    const now = history.snapshot(history.head).furniture;
    if (JSON.stringify(now) !== JSON.stringify(furniture)) {
      const details = element('details');
      details.append(element('summary', '页眉页脚有变化'), createChangeDiff({
        before: JSON.stringify(now, null, 2), insert: JSON.stringify(furniture, null, 2) }));
      main.insertBefore(details, tools.nextSibling);
    }
  }
  function populate() {
    list.replaceChildren();
    for (const node of [...history.nodes.values()].reverse()) {
      const label = [node.name || ({ plugin: '插件修改', 'page-furniture': '页眉页脚', history: '恢复版本', '初始版本': '初始版本' }[node.origin] || '编辑'),
        node.id === history.head && '当前', node.saved && '已保存',
        node.id === history.recovery && '恢复草稿',
        node.parent && parents.get(node.parent) > 1 && '分支'].filter(Boolean).join(' · ');
      const item = button(label, () => draw(node.id));
      item.dataset.id = node.id;
      item.append(element('small', new Date(node.time).toLocaleString() + '  #' + node.id + (node.parent ? ' ← #' + node.parent : '')));
      if (item.textContent.includes(search.value.trim())) list.append(item);
    }
  }
  if (portable) {
    const share = button('导出含历史的副本', () => {
      if (share.textContent !== '确认包含已删除内容') { share.textContent = '确认包含已删除内容'; return; }
      portable();
      close();
    });
    top.insertBefore(share, clearButton);
  }
  search.oninput = populate;
  populate();
  draw(history.recovery ?? history.detached ?? history.nodes.get(history.head).parent ?? history.head);
  dialog.onclose = () => dialog.remove();
  document.body.append(dialog);
  dialog.showModal();
}
