let active = null;
export function closeTablePicker() { active?.(); active = null; }

export function openTablePicker({ anchor = document.querySelector('[data-table-picker]'), onInsert, onClose = () => {} }) {
  closeTablePicker();
  const owner = anchor?.ownerDocument || document, panel = owner.createElement('div');
  panel.className = 'infinite-table-picker'; panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-label', '插入表格');
  panel.innerHTML = '<div class="infinite-table-picker-title">插入表格 <span></span></div><div class="infinite-table-picker-grid" role="group" aria-label="方向键选择行列，回车插入"></div><label><input type="checkbox" data-picker-header>首行为表头</label><button type="button" data-picker-exact>插入表格…</button>';
  const grid = panel.querySelector('.infinite-table-picker-grid'); let rows = 3, columns = 3, dialog;
  for (let r = 1; r <= 8; r++) for (let c = 1; c <= 10; c++) {
    const button = owner.createElement('button'); button.type = 'button'; button.dataset.row = r; button.dataset.column = c; button.setAttribute('aria-label', `${c} 列 ${r} 行`); grid.append(button);
  }
  const update = () => { panel.querySelector('.infinite-table-picker-title span').textContent = `${columns} 列 × ${rows} 行`; grid.querySelectorAll('button').forEach(button => { button.classList.toggle('active', +button.dataset.row <= rows && +button.dataset.column <= columns); button.tabIndex = +button.dataset.row === rows && +button.dataset.column === columns ? 0 : -1; }); };
  const insert = (r, c, header) => { cleanup(); onInsert(r, c, header); };
  const outside = event => { if (!panel.contains(event.target) && !dialog?.contains(event.target) && !anchor?.contains(event.target)) cleanup(); };
  function cleanup() { owner.removeEventListener('pointerdown', outside, true); owner.removeEventListener('keydown', escape); panel.remove(); dialog?.remove(); active = null; onClose(); }
  function escape(event) { if (event.key === 'Escape') { event.preventDefault(); cleanup(); } }
  active = cleanup; owner.body.append(panel); update();
  const theme = anchor && owner.defaultView.getComputedStyle(anchor);
  if (theme) for (const name of ['--ie-accent', '--ie-accent-background', '--ie-panel-background', '--ie-panel-border', '--ie-chrome-text']) {
    const value = theme.getPropertyValue(name); if (value) panel.style.setProperty(name, value);
  }
  const rect = anchor?.getBoundingClientRect() || { left: 20, bottom: 160 };
  Object.assign(panel.style, { left: `${Math.max(8, Math.min(rect.left, owner.defaultView.innerWidth - 265))}px`, top: `${Math.max(8, Math.min(rect.bottom + 5, owner.defaultView.innerHeight - panel.offsetHeight - 8))}px` });
  grid.querySelector('[tabindex="0"]').focus({ preventScroll: true });
  panel.addEventListener('pointerover', event => { if (event.target.dataset.row) { rows = +event.target.dataset.row; columns = +event.target.dataset.column; update(); } });
  panel.addEventListener('click', event => {
    if (event.target.dataset.row) insert(+event.target.dataset.row, +event.target.dataset.column, panel.querySelector('[data-picker-header]').checked);
    if (event.target.closest('[data-picker-exact]')) {
      panel.hidden = true; dialog = owner.createElement('dialog'); dialog.className = 'infinite-table-insert-dialog';
      dialog.innerHTML = '<form><h2>插入表格</h2><label>列数<input name="columns" type="number" min="1" max="20" value="4" required></label><label>行数<input name="rows" type="number" min="1" max="100" value="3" required></label><label><input name="header" type="checkbox">首行为表头</label><footer><button type="button" data-cancel>取消</button><button type="submit">插入</button></footer></form>';
      owner.body.append(dialog); dialog.showModal();
      dialog.querySelector('form').addEventListener('submit', event => { event.preventDefault(); const data = new FormData(event.target); insert(+data.get('rows'), +data.get('columns'), data.has('header')); });
      dialog.querySelector('[data-cancel]').addEventListener('click', cleanup); dialog.addEventListener('cancel', event => { event.preventDefault(); cleanup(); });
    }
  });
  panel.addEventListener('keydown', event => {
    if (event.target.matches('input') || event.target.hasAttribute('data-picker-exact')) return;
    if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) {
      event.preventDefault(); columns = Math.max(1, Math.min(10, columns + (event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0))); rows = Math.max(1, Math.min(8, rows + (event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0))); update(); grid.querySelector('[tabindex="0"]').focus();
    } else if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); insert(rows, columns, panel.querySelector('[data-picker-header]').checked); }
  });
  owner.addEventListener('pointerdown', outside, true); owner.addEventListener('keydown', escape);
  return cleanup;
}
