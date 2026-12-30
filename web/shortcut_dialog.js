import { bindingIndex, defaultBindings, displayKey, keyError, shortcutKey } from './shortcut_keys.js';

export function openShortcutDialog(target, { commands, bindings, mac, save, pluginKeys }) {
  const doc = target.document;
  if (doc.querySelector('#shortcut-dialog')) return;
  const dialog = doc.createElement('dialog');
  dialog.id = 'shortcut-dialog';
  dialog.setAttribute('aria-labelledby', 'shortcut-heading');
  dialog.innerHTML = `
    <header><h2 id="shortcut-heading">键盘快捷键</h2><button type="button" aria-label="关闭">×</button></header>
    <div class="shortcut-tools">
      <input type="search" aria-label="搜索快捷键" placeholder="搜索命令或按键，如 加粗、Ctrl+B">
      <select aria-label="筛选快捷键"><option value="">全部命令</option><option value="changed">已修改</option><option value="empty">未绑定</option></select>
    </div>
    <div class="shortcut-list"></div>
    <div class="shortcut-message" role="status"></div>
    <footer><button data-action="reset">全部恢复默认</button><button data-action="import">导入</button>
      <input hidden type="file" accept=".json,application/json"><button data-action="export">导出</button>
      <button data-action="cancel">取消</button><button data-action="apply">应用</button></footer>`;
  const find = selector => dialog.querySelector(selector);
  const list = find('.shortcut-list'), message = find('[role=status]'), search = find('[type=search]'), filter = find('select');
  const defaults = defaultBindings(commands);
  let draft = structuredClone(bindings);
  let recording = null;
  const button = (label, title, action) => {
    const node = doc.createElement('button');
    node.textContent = label;
    node.title = title;
    node.setAttribute('aria-label', title);
    node.onclick = action;
    return node;
  };
  const say = (text, error = false) => {
    message.textContent = text;
    message.classList.toggle('error', error);
  };
  const guide = () => say('点击按键可改绑，＋ 可添加另一组。按 Esc 取消录入。设置保存在此设备。');
  function propose(next, text) {
    try { bindingIndex(commands, next, mac); }
    catch (error) { say(error.message, true); return false; }
    draft = next;
    recording = null;
    draw();
    say(text);
    return true;
  }
  function record(command, index, node) {
    recording = { command, index };
    dialog.querySelector('.recording')?.classList.remove('recording');
    node.classList.add('recording');
    node.focus();
    say('正在设置「' + command.label + '」，请按下组合键。Esc 取消。');
  }
  function draw() {
    const query = search.value.toLowerCase().replaceAll(' ', '');
    const position = list.scrollTop;
    list.replaceChildren();
    let previous;
    for (const command of commands) {
      const { id, label, category, scope } = command;
      const keys = draft[id];
      const changed = keys.join() !== defaults[id].join();
      if (filter.value === 'changed' && !changed || filter.value === 'empty' && keys.length
        || ![label, id, category, ...keys.map(key => displayKey(key, mac))].join(' ').toLowerCase().replaceAll(' ', '').includes(query)) continue;
      if (category !== previous) {
        const heading = doc.createElement('h3');
        heading.textContent = previous = category;
        list.append(heading);
      }
      const row = doc.createElement('div');
      row.className = 'shortcut-row';
      row.dataset.command = id;
      const name = doc.createElement('span');
      name.textContent = label;
      const scopeLabel = doc.createElement('small');
      scopeLabel.textContent = { editor: '正文', rich: '所见即所得', global: '工作区', header: '页眉页脚', table: '表格内' }[scope];
      if (['bold', 'italic', 'strike', 'undo', 'redo'].includes(id)) scopeLabel.textContent = '正文、页眉页脚和注释';
      name.append(scopeLabel);
      const slots = doc.createElement('div');
      slots.className = 'shortcut-slots';
      keys.forEach((key, index) => {
        const group = doc.createElement('span');
        const caption = displayKey(key, mac);
        const edit = button(caption, '修改' + label + ' ' + caption, () => record(command, index, edit));
        group.append(edit, button('×', '移除' + label + ' ' + caption, () => {
          propose({ ...draft, [id]: keys.filter(k => k !== key) }, '已移除 ' + caption);
        }));
        slots.append(group);
      });
      const add = button(keys.length ? '＋' : '添加按键', '添加' + label + '快捷键', () => record(command, keys.length, add));
      slots.append(add);
      const reset = button('恢复', '恢复' + label + '默认快捷键', () => propose({ ...draft, [id]: defaults[id] }, '已恢复「' + label + '」'));
      reset.disabled = !changed;
      row.append(name, slots, reset);
      list.append(row);
    }
    if (!list.childElementCount) list.textContent = '没有匹配的命令';
    list.scrollTop = position;
  }
  function cancelRecording() {
    recording = null;
    dialog.querySelector('.recording')?.classList.remove('recording');
    guide();
  }
  function capture(event) {
    if (!recording) return;
    if (event.key === 'Tab') {
      const transfer = message.querySelector('button');
      recording = null;
      dialog.querySelector('.recording')?.classList.remove('recording');
      if (transfer) { event.preventDefault(); transfer.focus(); }
      else guide();
      return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.key === 'Escape') { cancelRecording(); return; }
    if (event.repeat || event.isComposing || ['Control','Meta','Alt','Shift'].includes(event.key)) return;
    const key = shortcutKey(event, mac);
    const error = keyError(key, mac);
    if (error) { say(error + '。请重新按键，或按 Esc 取消。', true); return; }
    const { command: { id, label }, index } = recording;
    const keys = [...draft[id]];
    keys[index] = key;
    const caption = displayKey(key, mac);
    const conflict = bindingIndex(commands, draft, mac).get(key);
    if (conflict && conflict.id !== id) {
      say(caption + ' 已绑定「' + conflict.label + '」。可重新按键或移至「' + label + '」。', true);
      message.append(button('移至此命令', '移至此命令', () => {
        propose({ ...draft, [conflict.id]: draft[conflict.id].filter(k => k !== key), [id]: keys }, '已改绑 ' + caption);
      }));
      return;
    }
    const warning = pluginKeys().get(key);
    const risk = warning ? '与插件「' + warning + '」重复，编辑器优先。'
      : /^(Meta\+|Mod\+(Shift\+)?[NLRTWHJP]|F[15]|Alt\+Arrow)/.test(key) ? '浏览器或系统可能优先处理此组合。' : '';
    propose({ ...draft, [id]: keys }, label + ' · ' + caption + '。' + risk);
  }
  dialog.addEventListener('keydown', capture, true);
  dialog.addEventListener('pointerdown', event => {
    if (recording && !message.contains(event.target)) cancelRecording();
  });
  search.oninput = filter.onchange = () => { cancelRecording(); list.scrollTop = 0; draw(); };
  find('header button').onclick = find('[data-action=cancel]').onclick = () => dialog.close();
  find('[data-action=reset]').onclick = () => propose(defaultBindings(commands), '已恢复全部默认快捷键。点击应用保存，取消可放弃。');
  const file = find('[type=file]');
  find('[data-action=import]').onclick = () => file.click();
  file.onchange = async () => {
    const input = file.files[0]; if (!input) return;
    file.value = '';
    try {
      if (input.size > 65536) throw new Error('配置文件过大');
      const data = JSON.parse(await input.text());
      if (data?.version !== 1) throw new Error('不支持的配置版本');
      propose(data.bindings, '已导入配置，点击应用保存。');
    } catch (error) { say('导入失败，' + error.message, true); }
  };
  find('[data-action=export]').onclick = () => {
    const link = doc.createElement('a');
    link.href = target.URL.createObjectURL(new target.Blob([JSON.stringify({ version: 1, bindings: draft }, null, 2)], { type: 'application/json' }));
    link.download = 'infinite-shortcuts.json';
    link.click();
    target.setTimeout(() => target.URL.revokeObjectURL(link.href), 1000);
  };
  find('[data-action=apply]').onclick = () => {
    if (save(draft)) dialog.close();
    else {
      say('设备存储不可用，快捷键仅在本次运行中生效。', true);
      find('[data-action=cancel]').textContent = '关闭';
    }
  };
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  const shell = doc.querySelector('.word-shell');
  if (shell) {
    const theme = target.getComputedStyle(shell);
    for (const name of ['--ie-panel-background', '--ie-shell-text', '--ie-panel-border']) {
      dialog.style.setProperty(name, theme.getPropertyValue(name));
    }
  }
  doc.body.append(dialog);
  draw(); guide(); dialog.showModal(); search.focus();
}
