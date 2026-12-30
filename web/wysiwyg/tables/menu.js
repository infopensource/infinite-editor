import { canEditTable, selectedTableAxes, tablePageBreakRow } from './commands.js';
import { columnLabel } from './model.js';

const remove = [
  ['delete-rows', '删除所选行'],
  ['delete-cols', '删除所选列'],
  ['delete-table', '删除表格'],
  ['clear', '清空所选内容'],
];

export function populateTableMenu(menu, context, kind) {
  const pageBreak = context.model.pageBreaks[tablePageBreakRow(context)];
  const groups = kind === 'delete' ? [
    ['删除', remove],
  ] : [
    ['插入行列', [['row-before', '上方插入行'], ['row-after', '下方插入行'], ['col-before', '左侧插入列'], ['col-after', '右侧插入列']]],
    ['单元格', [['merge', '合并单元格'], ['split', '拆分单元格'], ['select-all', '选中整表'], ['clear', '清空内容']]],
    ['布局', [['layout', '表格尺寸…'], ['page-break', pageBreak ? '取消行前分页' : '行前分页'], ['header', '首行为表头'], ['delete-menu', '删除…']]],
  ];
  const document = menu.ownerDocument;
  menu.dataset.kind = kind;
  menu.setAttribute('aria-label', kind === 'delete' ? '删除表格内容' : '表格操作');
  menu.replaceChildren(...groups.map(([title, commands]) => {
    const section = document.createElement('div');
    section.className = 'infinite-table-menu-group';
    section.setAttribute('role', 'group');
    section.setAttribute('aria-label', title);
    const label = document.createElement('span');
    label.className = 'infinite-table-menu-label';
    label.setAttribute('aria-hidden', 'true');
    label.textContent = title;
    section.append(label);
    for (const [action, text] of commands) {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.tableCommand = action;
      button.disabled = !canEditTable(context, action);
      button.textContent = text;
      button.tabIndex = -1;
      button.setAttribute('role', action === 'header' ? 'menuitemcheckbox' : 'menuitem');
      if (action === 'header') button.setAttribute('aria-checked', String(context.model.header));
      section.append(button);
    }
    return section;
  }));
}

const uniformValue = values => values.every(value => value === values[0]) ? values[0] : undefined;

export function openTableLayoutDialog(document, context, { apply, onClose }) {
  const { model, cells } = context;
  const { rowIds, colIds } = selectedTableAxes(cells);
  const dimensions = [
    { key: 'rowHeightMm', label: '行高', scope: '第 ' + rowIds.map(row => row + 1).join('、') + ' 行', unit: 'mm', max: 1000,
      values: rowIds.map(row => model.rowHeightsMm[row]), reset: '自动' },
    { key: 'columnWidthMm', label: '列宽', scope: colIds.map(column => columnLabel(column)).join('、') + ' 列', unit: 'mm', max: 1000,
      values: colIds.map(column => model.widthsMm[column] ?? null), reset: '自适应' },
    { key: 'borderWidthPt', label: '边框线宽', scope: '整张表格', unit: 'pt', max: 20,
      values: [model.borderWidthPt], reset: '默认' },
  ];
  const dialog = document.createElement('dialog');
  dialog.className = 'infinite-table-layout-dialog';
  dialog.setAttribute('aria-labelledby', 'infinite-table-layout-title');
  dialog.innerHTML = '<form method="dialog"><h2 id="infinite-table-layout-title">表格尺寸</h2><div class="infinite-table-layout-fields"></div><footer><button value="cancel">取消</button><button value="apply" class="infinite-table-layout-apply">应用</button></footer></form>';
  const form = dialog.querySelector('form');
  const fields = form.querySelector('.infinite-table-layout-fields');
  const inputs = dimensions.map(({ key, label, scope, unit, max, values, reset }) => {
    const initial = uniformValue(values);
    const row = document.createElement('div');
    row.className = 'infinite-table-layout-field';
    const fieldLabel = document.createElement('label');
    fieldLabel.htmlFor = 'infinite-table-' + key;
    fieldLabel.textContent = label;
    const hint = document.createElement('small');
    hint.id = fieldLabel.htmlFor + '-scope';
    hint.textContent = scope;
    fieldLabel.append(hint);
    const number = document.createElement('input');
    number.id = fieldLabel.htmlFor;
    number.dataset.tableLayoutField = key;
    number.setAttribute('aria-describedby', hint.id);
    number.type = 'number';
    number.min = '0.1';
    number.max = String(max);
    number.step = 'any';
    number.value = initial ?? '';
    number.placeholder = initial === undefined ? '混合' : reset;
    const units = document.createElement('span');
    units.className = 'infinite-table-layout-unit';
    units.textContent = unit;
    const restore = document.createElement('button');
    restore.type = 'button';
    restore.textContent = '还原';
    restore.setAttribute('aria-label', label + '恢复' + reset);
    restore.disabled = initial === null;
    let resetRequested = false;
    restore.addEventListener('click', () => {
      resetRequested = true;
      number.value = '';
      number.placeholder = reset;
      restore.disabled = true;
      number.focus();
    });
    number.addEventListener('input', () => {
      resetRequested = false;
      restore.disabled = initial === null && number.value === '';
    });
    row.append(fieldLabel, number, units, restore);
    fields.append(row);
    return () => {
      const value = number.value === '' ? null : number.valueAsNumber;
      if (resetRequested || (value !== (initial ?? null))) return [key, value];
      return null;
    };
  });
  form.addEventListener('submit', event => {
    if (event.submitter?.value === 'cancel') return;
    event.preventDefault();
    apply(Object.fromEntries(inputs.map(read => read()).filter(Boolean)));
    dialog.close();
  });
  dialog.addEventListener('close', () => {
    dialog.remove();
    onClose();
  }, { once: true });
  document.body.append(dialog);
  dialog.showModal();
  dialog.querySelector('input').focus({ preventScroll: true });
  return dialog;
}
