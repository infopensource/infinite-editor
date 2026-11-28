import { MinimalWysiwygEditor, parseMarkdown } from '../../wysiwyg/editor.js';
import { toolbarCommands } from '../../wysiwyg/commands/toolbar.js';
import { TextSelection } from 'prosemirror-state';

try {
  const editor = new MinimalWysiwygEditor(document.getElementById('host'), '中文段落 English words '.repeat(24));
  const commands = toolbarCommands(editor.state.schema);
  const results = [];
  for (const align of ['left', 'center', 'right', 'justify']) {
    commands[`align_${align}`](editor.state, tr => editor.view.dispatch(tr));
    const paragraph = editor.view.dom.querySelector('p');
    const style = getComputedStyle(paragraph);
    if (style.textAlign !== align || style.textAlignLast !== 'auto') throw new Error(`Incorrect style: ${align}`);
    const range = document.createRange();
    range.selectNodeContents(paragraph);
    const rects = [...range.getClientRects()].filter(rect => rect.width > 0);
    const bounds = paragraph.getBoundingClientRect();
    const first = rects[0];
    if (align === 'center' && Math.abs((first.left + first.right) / 2 - (bounds.left + bounds.right) / 2) > 2) throw new Error('Center alignment geometry');
    if (align === 'right' && Math.abs(first.right - bounds.right) > 2) throw new Error('Right alignment geometry');
    if (align === 'justify' && Math.abs(first.width - bounds.width) > 3) throw new Error('Justification geometry');
    results.push({ align, lines: rects.length });
  }
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.atEnd(editor.state.doc)));
  editor.view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }));
  if (editor.state.doc.childCount !== 2 || editor.state.doc.lastChild.attrs.textAlign !== 'justify') throw new Error('Enter lost paragraph alignment');
  editor.destroy();
  const buttons = document.createElement('div');
  buttons.innerHTML = ['left', 'center', 'right', 'justify'].map(align => `<button data-paragraph-alignment="${align}">${align}</button>`).join('');
  document.body.append(buttons);
  const tableEditor = new MinimalWysiwygEditor(document.getElementById('host'), '| 标题甲 | 标题乙 |\n| :--- | ---: |\n| 测试正文 | 保留对齐 |');
  let target;
  tableEditor.state.doc.descendants((node, position) => { if (node.type.name === 'table_cell' && target === undefined) target = position + 2; });
  tableEditor.view.dispatch(tableEditor.state.tr.setSelection(TextSelection.create(tableEditor.state.doc, target)));
  for (const align of ['center', 'right', 'left', 'justify']) {
    const command = toolbarCommands(tableEditor.state.schema)[`align_${align}`];
    if (!command(tableEditor.state, tr => tableEditor.view.dispatch(tr))) throw new Error('Table alignment command was ignored');
    const cell = tableEditor.view.dom.querySelector('td');
    if (getComputedStyle(cell).textAlign !== align || getComputedStyle(cell).textAlignLast !== 'auto') throw new Error(`Cell alignment style: ${align}`);
    const range = document.createRange(); range.selectNodeContents(cell);
    const text = [...range.getClientRects()].find(rect => rect.width > 0), bounds = cell.getBoundingClientRect();
    if (align === 'center' && Math.abs((text.left + text.right) / 2 - (bounds.left + bounds.right) / 2) > 2) throw new Error('Cell center alignment geometry');
    if (align === 'right' && Math.abs(text.right - (bounds.right - 9.5)) > 2) throw new Error('Cell right alignment geometry');
    if (align === 'left' && Math.abs(text.left - (bounds.left + 9.5)) > 2) throw new Error('Cell left alignment geometry');
    const cellButton = buttons.querySelector(`[data-paragraph-alignment="${align}"]`);
    if (cellButton.getAttribute('aria-pressed') !== 'true') throw new Error('Table alignment toolbar state');
    if (getComputedStyle(tableEditor.view.dom.querySelectorAll('td')[1]).textAlign !== 'right') throw new Error('Table alignment touched unselected cell');
    const reloaded = parseMarkdown(tableEditor.getMarkdown());
    if (!reloaded.eq(tableEditor.state.doc)) throw new Error('Table alignment lost on Markdown reload');
    results.push({ tableAlign: align, geometry: true, roundTrip: true, toolbar: true });
  }
  tableEditor.view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', code: 'KeyE', ctrlKey: true, bubbles: true, cancelable: true }));
  if (getComputedStyle(tableEditor.view.dom.querySelector('td')).textAlign !== 'center') throw new Error('Table alignment shortcut');
  tableEditor.destroy();
  document.getElementById('result').textContent = JSON.stringify({ ok: true, results });
} catch (error) {
  document.getElementById('result').textContent = JSON.stringify({ ok: false, error: error.stack });
}
