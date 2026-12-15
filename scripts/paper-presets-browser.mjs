import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

export async function testPaperPresets({ send, evaluate, until, output }) {
  const check = (condition, message) => { if (!condition) throw new Error(message); };
  const tab = name => evaluate(`[...document.querySelectorAll('.tabs-row button')].find(button => button.textContent === ${JSON.stringify(name)}).click()`);
  const button = label => evaluate(`[...document.querySelectorAll('.paper-presets-dialog button')].find(button => button.textContent === ${JSON.stringify(label)}).click()`);
  const field = async (label, value) => {
    const selector = `.paper-presets-dialog [aria-label=${JSON.stringify(label)}]`;
    await evaluate(`(() => {
      const input = document.querySelector(${JSON.stringify(selector)});
      const setter = Object.getOwnPropertyDescriptor(input.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype, 'value').set;
      setter.call(input, ${JSON.stringify(value)});
      input.dispatchEvent(new Event(input.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
    })()`);
  };
  const open = async () => {
    await evaluate(`document.querySelector('.paper-presets-main button').click()`);
    await until(`!!document.querySelector('.paper-presets-dialog input')`, 'Preset dialog did not open');
    check(await evaluate(`document.querySelector('[aria-label="预设纸张模式"]').value.toLowerCase() === JSON.parse(document.querySelector('.word-shell').dataset.pageLayout).paper.mode`), 'Initial paper selection does not match the document');
    check(await evaluate(`document.querySelector('[aria-label="预设纸张方向"]').value === JSON.parse(document.querySelector('.word-shell').dataset.pageLayout).paper.orientation`), 'Initial orientation does not match the document');
  };
  const layout = () => evaluate(`JSON.parse(document.querySelector('.word-shell').dataset.pageLayout)`);
  const selectPreset = async name => {
    await evaluate(`(() => {
      const select = document.querySelector('[aria-label="纸张与布局预设"]');
      select.value = ${JSON.stringify(name)}; select.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
  };
  await tab('布局');
  await until(`document.querySelector('.paper-presets-main button')?.disabled === false`, 'Preset storage did not load');
  await evaluate(`[...document.querySelectorAll('.paper-mode-actions button')].find(button => button.textContent === '无缝').click()`);
  await until(`!!document.querySelector('.editor-surface.seamless-mode')`, 'Seamless mode did not apply');
  await until(`document.querySelector('.zoom-slider').value === '100'`, 'Continuous mode retained fixed-paper zoom');
  await until(`document.querySelector('.infinite-pm-page').dataset.paginationState === 'idle' && !document.querySelector('.ProseMirror').style.paddingBottom`, 'Fixed-page tail was not cleared');
  const geometry = async () => evaluate(`(() => {
    const viewport = document.querySelector('.editor-surface');
    const page = document.querySelector('.infinite-pm-page');
    const host = document.querySelector('.ProseMirror');
    const v = viewport.getBoundingClientRect(), p = page.getBoundingClientRect();
    return { width: v.width, pageWidth: p.width, height: v.height, pageHeight: p.height,
      scrollWidth: viewport.scrollWidth, clientWidth: viewport.clientWidth,
      inset: host.getBoundingClientRect().left - p.left,
      border: getComputedStyle(page).borderWidth, shadow: getComputedStyle(page).boxShadow,
      background: getComputedStyle(viewport).backgroundColor };
  })()`);
  const empty = await geometry();
  check(Math.abs(empty.pageHeight - empty.height) < 2, `Empty canvas does not fit the viewport: ${JSON.stringify(empty)}`);
  check(empty.border === '0px' && empty.shadow === 'none' && Math.abs(empty.inset - 18) < 1, `Continuous canvas retained paper decoration or margins: ${JSON.stringify(empty)}`);
  check(empty.background === 'rgb(255, 255, 255)', 'Continuous canvas is not white');
  const widths = [];
  for (const width of [760, 1360]) {
    await send('Emulation.setDeviceMetricsOverride', { width, height: 820, deviceScaleFactor: 1, mobile: false });
    await evaluate(`new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))`);
    const state = await geometry(); widths.push(state);
    check(state.pageWidth <= state.width + 1 && state.scrollWidth <= state.clientWidth + 1, `Canvas overflowed the editor: ${JSON.stringify(state)}`);
  }
  await evaluate(`document.querySelector('.ProseMirror').focus()`);
  const content = Array.from({ length: 70 }, (_, index) => `连续正文 ${index + 1}：随编辑区宽度换行，不受固定纸张和分页影响。`).join('\n\n');
  await send('Input.insertText', { text: content });
  await until(`document.querySelector('.editor-surface').scrollHeight > document.querySelector('.editor-surface').clientHeight`, 'Long continuous document did not scroll');
  check(await evaluate(`document.querySelectorAll('.infinite-pm-page-gap').length === 0`), 'Continuous mode contains page gaps');
  await until(`window.InfiniteMarkdownEditor.getValue().includes('连续正文 70')`, 'Rich edit did not synchronize to the document');
  const before = await evaluate(`window.InfiniteMarkdownEditor.getValue()`);

  await open();
  const dialogScreenshot = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(output, 'paper-presets-dialog.png'), Buffer.from(dialogScreenshot.data, 'base64'));
  await field('布局预设名称', '横向报告');
  await field('预设纸张模式', 'Custom');
  await field('预设纸张方向', 'landscape');
  for (const [label, value] of [['宽度 (mm)', '180'], ['高度 (mm)', '260'], ['上边距 (mm)', '12'], ['右边距 (mm)', '15'], ['下边距 (mm)', '18'], ['左边距 (mm)', '21']]) await field(label, value);
  await button('保存预设');
  await until(`document.querySelector('.paper-presets-dialog [role=status]')?.textContent.includes('已保存')`, 'Preset did not save');
  check((await layout()).paper.mode === 'seamless', 'Saving a preset changed document layout');
  await button('应用布局');
  await until(`JSON.parse(document.querySelector('.word-shell').dataset.pageLayout).paper.mode === 'custom'`, 'Preset did not apply');
  const applied = await layout();
  check(applied.paper.orientation === 'landscape' && applied.margins.left_mm === 21, 'Orientation or margins were lost');
  check(await evaluate(`getComputedStyle(document.querySelector('.infinite-pm-page')).getPropertyValue('--page-width').trim() === '260.000mm'`), 'Landscape dimensions were not rendered');
  check(await evaluate(`window.InfiniteMarkdownEditor.getValue() === ${JSON.stringify(before)}`), 'Layout edit changed document content');
  await open();
  await field('上边距 (mm)', '190');
  await button('应用布局');
  await until(`document.querySelector('.paper-presets-dialog [role=status]')?.textContent.includes('页边距过大')`, 'Oversized margins were accepted');
  await button('关闭');
  check(JSON.stringify(await layout()) === JSON.stringify(applied), 'Invalid/closed draft changed document layout');

  await evaluate(`setTimeout(() => location.reload(), 0)`);
  await until(`!!document.querySelector(".home-ribbon")`, "Workspace did not remount");
  await until(`!!document.querySelector('.ProseMirror') && !document.querySelector('[data-slot="dialog-content"]')`, 'Editor did not reload');
  await tab('布局');
  await until(`!!document.querySelector('.paper-presets-main option[value="横向报告"]')`, 'Preset did not survive reload');
  await selectPreset('横向报告');
  await until(`JSON.parse(document.querySelector('.word-shell').dataset.pageLayout).paper.orientation === 'landscape'`, 'Persisted preset could not be reapplied');
  await open();
  await field('编辑布局预设', '横向报告');
  await field('布局预设名称', '新版报告');
  await field('左边距 (mm)', '25');
  await button('保存预设');
  await until(`document.querySelector('.paper-presets-dialog [role=status]')?.textContent.includes('已保存')`, 'Edited preset did not save');
  const saved = await evaluate(`JSON.parse(localStorage.getItem('infinite-editor.paper-presets.v1'))`);
  check(saved.length === 1 && saved[0].name === '新版报告' && saved[0].margins.left_mm === 25, 'Renaming a preset duplicated or lost it');
  await button('删除预设');
  await until(`localStorage.getItem('infinite-editor.paper-presets.v1') === '[]'`, 'Preset deletion was not persisted');
  check((await layout()).margins.left_mm === 21, 'Deleting a preset changed current document');
  await button('关闭');
  await evaluate(`[...document.querySelectorAll('.paper-mode-actions button')].find(button => button.textContent === '无缝').click()`);
  await until(`!!document.querySelector('.editor-surface.seamless-mode')`, 'Return to continuous mode failed');
  await until(`document.querySelector('.infinite-pm-page').dataset.paginationState === 'idle'`, 'Continuous layout did not settle');
  const screenshot = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(output, 'seamless-presets.png'), Buffer.from(screenshot.data, 'base64'));
  return { ok: true, empty, widths, persistence: 'create, apply, reload, edit, rename, delete', screenshot: join(output, 'seamless-presets.png') };
}
