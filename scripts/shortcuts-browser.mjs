import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

export async function testShortcuts({ send, evaluate, until, output }) {
  const click = selector => evaluate(`document.querySelector('${selector}').click()`);
  const press = async (key, modifiers = 2) => {
    for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', {
      type, key, code: key === ',' ? 'Comma' : 'Key' + key.toUpperCase(), modifiers,
      windowsVirtualKeyCode: key === ',' ? 188 : key.toUpperCase().charCodeAt(0),
    });
  };
  const editor = '#infinite-prosemirror-host .ProseMirror';
  const ready = `!!document.querySelector('${editor}') && !!window.InfiniteShortcuts && !document.querySelector('[data-slot="dialog-content"]')`;
  const configure = async (id, key, modifiers) => {
    await click(`#shortcut-dialog [data-command="${id}"] .shortcut-slots button`);
    await press(key, modifiers);
  };
  await until(ready, 'Shortcuts did not initialize');
  await evaluate(`document.querySelector('${editor}').focus()`);
  await send('Input.insertText', { text: '快捷键测试' });
  await evaluate(`window.InfiniteWysiwygEditor.search('infinite-prosemirror-host', '快捷键测试')`);
  await press('b');
  await until(`document.querySelector('${editor} strong')?.textContent === '快捷键测试'`, 'Bold failed');
  await press('z');
  await until(`!document.querySelector('${editor} strong')`, 'Undo failed');
  await press(',');
  await until(`!!document.querySelector('#shortcut-dialog[open]')`, 'Shortcut dialog did not open');
  await configure('bold', 'i');
  assert.match(await evaluate('document.querySelector(".shortcut-message").textContent'), /斜体/);
  await press('b', 10);
  await configure('page_furniture', 'g', 10);
  await configure('view_source', 'm', 10);
  await configure('find', 'f', 10);
  writeFileSync(join(output, 'shortcuts.png'), Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
  await click('#shortcut-dialog [data-action=apply]');
  await until(`!document.querySelector('#shortcut-dialog')`, 'Dialog did not close');
  await evaluate(`window.InfiniteWysiwygEditor.search('infinite-prosemirror-host', '快捷键测试')`);
  await press('b');
  assert.equal(await evaluate(`!!document.querySelector('${editor} strong')`), false);
  await press('b', 10);
  await until(`!!document.querySelector('${editor} strong')`, 'Rebound bold failed');
  await press('g', 10);
  await until(`!!document.querySelector('#page-furniture-dialog[open]')`, 'Page furniture shortcut failed');
  await evaluate(`document.querySelector('#page-furniture-dialog .page-furniture-text-editor').focus()`);
  await press('b', 10);
  await send('Input.insertText', { text: '局部' });
  await until(`document.querySelector('#page-furniture-dialog strong')?.textContent === '局部'`, 'Rebound local shortcut failed');
  await click('#page-furniture-dialog .page-furniture-cancel');
  await until(`!document.querySelector('#page-furniture-dialog')`, 'Page furniture did not close');
  await press('m', 10);
  await until(`!!document.querySelector('#markdown-editor-host .cm-content') && !document.querySelector('[data-slot="dialog-content"]')`, 'Source mode failed');
  await evaluate(`document.querySelector('.cm-content').focus()`);
  await press('f', 10);
  await until(`document.activeElement.id === 'title-search'`, 'Remapped find failed');
  await send('Page.reload');
  await until(ready, 'Editor did not remount');
  assert.equal(await evaluate(`window.InfiniteShortcuts.caption('bold')`), 'Ctrl+Shift+B');
  await click('.tabs-row button[title="文件"]');
  await until(`!!document.querySelector('#file-settings')`, 'File tab missing');
  await click('#file-settings');
  await until(`!!document.querySelector('[data-open-shortcuts]')`, 'Settings shortcut entry missing');
  await click('[data-open-shortcuts]');
  await click('#shortcut-dialog [data-action=reset]');
  await click('#shortcut-dialog [data-action=apply]');
  assert.equal(await evaluate(`window.InfiniteShortcuts.caption('bold')`), 'Ctrl+B');
  return { ok: true, output };
}
