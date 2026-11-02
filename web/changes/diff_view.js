// Editor-owned passive diff rendering, shared by document review and plugins.
const node = (tag, text, attrs = {}) => { const el = document.createElement(tag); if (text != null) el.textContent = text; for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value); return el; };
const button = (label, action) => { const el = node('button', label, { type: 'button' }); el.addEventListener('click', action); return el; };
// Bounded line diff: keep large generated chapters linear, refine small hunks.
export function diffLines(before, after) {
  const a = before ? before.split('\n') : [], b = after ? after.split('\n') : [];
  let start = 0, end = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  while (end < a.length - start && end < b.length - start && a[a.length - end - 1] === b[b.length - end - 1]) end++;
  const left = a.slice(start, a.length - end), right = b.slice(start, b.length - end), result = a.slice(0, start).map(text => ({ type: 'context', text }));
  if (left.length * right.length <= 250000) {
    const width = right.length + 1, matrix = new Uint16Array((left.length + 1) * width);
    for (let i = left.length - 1; i >= 0; i--) for (let j = right.length - 1; j >= 0; j--) matrix[i * width + j] = left[i] === right[j] ? 1 + matrix[(i + 1) * width + j + 1] : Math.max(matrix[(i + 1) * width + j], matrix[i * width + j + 1]);
    let i = 0, j = 0;
    while (i < left.length || j < right.length) {
      if (i < left.length && j < right.length && left[i] === right[j]) { result.push({ type: 'context', text: left[i++] }); j++; }
      else if (i < left.length && (j === right.length || matrix[(i + 1) * width + j] >= matrix[i * width + j + 1])) result.push({ type: 'remove', text: left[i++] });
      else result.push({ type: 'add', text: right[j++] });
    }
  } else result.push(...left.map(text => ({ type: 'remove', text })), ...right.map(text => ({ type: 'add', text })));
  result.push(...a.slice(a.length - end).map(text => ({ type: 'context', text })));
  return result;
}
export function createChangeDiff(edit) {
  const root = node('div', null, { class: 'ie-diff-view' }), tabs = node('div', null, { class: 'ie-diff-tabs', role: 'tablist', 'aria-label': '修改视图' });
  const body = node('div', null, { class: 'ie-diff-body' }), lines = diffLines(edit.before, edit.insert);
  function source(text, kind, start) {
    const pre = node('pre', null, { class: `ie-diff-source ie-${kind}` });
    for (const [index, textLine] of text.split('\n').entries()) { const line = node('span', null, { class: 'ie-diff-line' }); line.append(node('span', String(start + index), { class: 'ie-line-number', 'aria-hidden': 'true' }), node('span', textLine || ' ')); pre.append(line); }
    if (!text) pre.replaceChildren(node('span', kind === 'before' ? '（此处插入新内容）' : '（内容已删除）', { class: 'ie-diff-empty' }));
    return pre;
  }
  let mode = 'diff';
  const choices = [['diff', '对比'], ['before', '修改前'], ['after', '修改后'], ['split', '并排']];
  function draw() {
    body.replaceChildren(); body.dataset.view = mode;
    for (const tab of tabs.children) { tab.setAttribute('aria-selected', String(tab.dataset.view === mode)); tab.tabIndex = tab.dataset.view === mode ? 0 : -1; }
    if (mode === 'before' || mode === 'after') body.append(source(mode === 'before' ? edit.before : edit.insert, mode, edit.line || 1));
    else if (mode === 'split') {
      for (const [title, value, kind] of [['修改前', edit.before, 'before'], ['修改后', edit.insert, 'after']]) { const pane = node('div', null, { class: 'ie-diff-pane' }); pane.append(node('small', title), source(value, kind, edit.line || 1)); body.append(pane); }
    } else {
      const pre = node('pre', null, { class: 'ie-diff-source' }); let oldLine = edit.line || 1, newLine = edit.line || 1;
      for (const item of lines) {
        const line = node('span', null, { class: `ie-diff-line ie-diff-${item.type}` });
        line.append(node('span', item.type === 'add' ? '' : String(oldLine++), { class: 'ie-line-number', 'aria-hidden': 'true' }), node('span', item.type === 'remove' ? '' : String(newLine++), { class: 'ie-line-number', 'aria-hidden': 'true' }), node('span', item.type === 'add' ? '+' : item.type === 'remove' ? '−' : ' ', { class: 'ie-diff-sign', 'aria-hidden': 'true' }), node('span', item.text || ' ')); pre.append(line);
      }
      body.append(pre);
    }
  }
  for (const [id, label] of choices) { const tab = button(label, () => { mode = id; draw(); }); tab.dataset.view = id; tab.setAttribute('role', 'tab'); tabs.append(tab); }
  tabs.addEventListener('keydown', event => { if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return; event.preventDefault(); const index = choices.findIndex(([id]) => id === mode); const next = event.key === 'Home' ? 0 : event.key === 'End' ? choices.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + choices.length) % choices.length; tabs.children[next].click(); tabs.children[next].focus(); });
  root.append(tabs, body); draw(); return root;
}
