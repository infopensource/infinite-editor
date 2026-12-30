// Store portable key names rather than layout-dependent display strings.
export const shortcutStorageKey = 'infinite-editor.shortcuts.v1';

export function shortcutCommands({ mac = false, desktop = false } = {}) {
  const commands = [];
  function group(category, scope, rows) {
    for (const [id, label, ...keys] of rows) {
      commands.push({ id, label, category, scope, keys: keys.filter(Boolean) });
    }
  }
  group('文件与搜索', 'global', [
    ['save', '保存', 'Mod+S'], ['open', '打开文档', 'Mod+O'],
    ['new', '新建文档包', desktop && 'Mod+N'], ['new_markdown', '新建 Markdown'],
    ['find', '查找', 'Mod+F'], ['replace', '替换', mac ? 'Mod+Alt+F' : 'Mod+H'],
    ['shortcuts', '快捷键设置', 'Mod+,'], ['palette', '插件命令面板', 'Mod+Shift+P'],
  ]);
  group('编辑与格式', 'editor', [
    ['undo', '撤销', 'Mod+Z'], ['redo', '重做', 'Mod+Shift+Z', !mac && 'Mod+Y'],
    ['bold', '加粗', 'Mod+B'], ['italic', '斜体', 'Mod+I'], ['strike', '删除线', 'Mod+Shift+X'],
    ['inline_code', '行内代码', !mac && 'Mod+`'], ['link', '超链接', 'Mod+K'], ['unlink', '移除链接', 'Mod+Shift+K'],
  ]);
  group('编辑与格式', 'header', [['underline', '下划线', 'Mod+U']]);
  group('段落', 'editor', [
    ['paragraph', '正文', 'Mod+Alt+0'],
    ...Array.from({ length: 6 }, (_, i) => ['heading' + (i + 1), '标题 ' + (i + 1), 'Mod+Alt+' + (i + 1)]),
    ['ordered_list', '有序列表', 'Mod+Shift+7'], ['unordered_list', '无序列表', 'Mod+Shift+8'],
    ['task_list', '任务列表', 'Mod+Shift+9'], ['quote', '引用'],
  ]);
  group('段落', 'rich', [
    ['align_left', '左对齐', 'Mod+L'], ['align_center', '居中', 'Mod+E'],
    ['align_right', '右对齐', 'Mod+R'], ['align_justify', '两端对齐', 'Mod+J'],
  ]);
  group('插入', 'editor', [
    ['page_break', '分页符', 'Mod+Enter'], ['hard_break', '硬换行', 'Shift+Enter'],
    ['page_furniture', '页眉页脚'], ['image', '图片'], ['formula', '公式'],
    ['table_picker', '表格'], ['code_block', '代码块'], ['horizontal_rule', '分隔线'],
    ['footnote', '脚注'], ['endnote', '尾注'], ['authors', '作者'], ['abstract', '摘要'],
  ]);
  group('表格', 'table', [
    ['table_edit:row-before', '上方插入行'], ['table_edit:row-after', '下方插入行'],
    ['table_edit:col-before', '左侧插入列'], ['table_edit:col-after', '右侧插入列'],
    ['table_edit:merge', '合并单元格'], ['table_edit:split', '拆分单元格'],
    ['table_edit:select-all', '选中整表'], ['table_edit:distribute', '平均列宽'],
    ['table_edit:layout', '表格尺寸'], ['table_edit:page-break', '行前分页'],
  ]);
  group('视图', 'global', [
    ['view_rich', '所见即所得'], ['view_source', 'Markdown 源码'], ['view_split', '双栏预览'],
    ['ribbon', '展开或折叠功能区'], ['ruler', '显示或隐藏标尺'],
    ['zoom_in', '放大', 'Mod+=', 'Mod+Shift+='], ['zoom_out', '缩小', 'Mod+-'], ['zoom_reset', '实际大小', 'Mod+0'],
  ]);
  return commands;
}

const shifted = '~!@#$%^&*()_+{}|:"<>?';
const plain = "`1234567890-=[]\\;',./";
const modifiers = ['Mod', 'Ctrl', 'Meta', 'Alt', 'Shift'];
const names = new Set(['Enter', 'Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown']);
export function shortcutKey(event, mac) {
  if (event.isComposing || event.keyCode === 229 || event.getModifierState?.('AltGraph')) return '';
  let key = event.key;
  if (!key || ['Dead', 'Process', 'Unidentified', 'AltGraph'].includes(key)) return '';
  if (key === ' ') key = 'Space';
  else if (key.length === 1) {
    const index = shifted.indexOf(key);
    if (index >= 0) key = plain[index];
    if (!/^[a-zA-Z0-9]$/.test(key) && !plain.includes(key)) {
      if (/^Key[A-Z]$/.test(event.code)) key = event.code.slice(3);
      else if (/^Digit[0-9]$/.test(event.code)) key = event.code.slice(5);
    }
    key = key.toUpperCase();
  }
  if (!isKey(key)) return '';
  return [(mac ? event.metaKey : event.ctrlKey) && 'Mod', mac && event.ctrlKey && 'Ctrl',
    !mac && event.metaKey && 'Meta', event.altKey && 'Alt', event.shiftKey && 'Shift', key].filter(Boolean).join('+');
}
function isKey(key) {
  return names.has(key) || /^[A-Z0-9]$|^F(?:[1-9]|1[0-9]|2[0-4])$/.test(key) || (key.length === 1 && plain.includes(key));
}
export function displayKey(key, mac) {
  return key.split('+').map(part => part === 'Mod' ? (mac ? '⌘' : 'Ctrl')
    : part === 'Alt' && mac ? '⌥' : part === 'Meta' ? 'Win' : part).join('+');
}

export function keyError(key, mac) {
  if (typeof key !== 'string' || !key || key.length > 48) return '无效的按键组合';
  const parts = key.split('+'), last = parts.pop();
  if (!isKey(last) || parts.join('+') !== modifiers.filter(m => parts.includes(m)).join('+')
    || parts.some(part => !part) || parts.includes(mac ? 'Meta' : 'Ctrl')) return '无效的按键组合';
  if (!parts.some(m => m !== 'Shift') && !/^F\d+$/.test(last) && key !== 'Shift+Enter')
    return '请搭配 Ctrl、⌘ 或 Alt，或使用功能键，避免影响打字';
  if (mac && parts.includes('Alt') && !parts.includes('Mod') && !parts.includes('Ctrl')) return '请保留 Option 输入特殊字符的功能';
  if (/^Mod\+(A|C|X|V|Shift\+V|Q|W|Shift\+W|T|Shift\+T)$/.test(key) || key === 'Alt+F4' || key === 'Mod+Space')
    return '此组合保留给系统、剪贴板或全选操作';
  return '';
}

export function defaultBindings(commands) {
  return Object.fromEntries(commands.map(({ id, keys }) => [id, [...keys]]));
}
export function bindingIndex(commands, bindings, mac) {
  const index = new Map();
  if (!bindings || typeof bindings !== 'object' || Array.isArray(bindings)
    || Object.keys(bindings).some(id => !commands.some(c => c.id === id))) throw new Error('快捷键配置包含未知命令');
  for (const command of commands) {
    const keys = bindings[command.id];
    if (!Array.isArray(keys) || keys.length > 12) throw new Error('每条命令最多可设置 12 组按键');
    for (const key of keys) {
      const error = keyError(key, mac);
      if (error) throw new Error(error);
      if (index.has(key)) throw new Error(`${displayKey(key, mac)} 已绑定「${index.get(key).label}」，不能重复绑定「${command.label}」`);
      index.set(key, command);
    }
  }
  return index;
}
