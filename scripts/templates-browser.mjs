import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export async function testTemplates({ send, evaluate, until, output }) {
  const resize = width => send('Emulation.setDeviceMetricsOverride', {width, height: 920, deviceScaleFactor: 1, mobile: false});
  const tab = label => evaluate(`[...document.querySelectorAll('.tabs-row button')].find(b => b.textContent === '${label}').click()`);
  const click = selector => evaluate(`document.querySelector('${selector}').click()`);
  const mode = label => evaluate(`[...document.querySelectorAll('.status-view')].find(b => b.textContent.startsWith('${label}')).click()`);
  const shot = async name => {
    await evaluate("document.querySelector('.editor-surface').scrollTop = 0");
    await evaluate('new Promise(resolve => setTimeout(resolve, 180))');
    const {data} = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(output, name + '.png'), Buffer.from(data, 'base64'));
  };
  const select = async key => {
    await click(`[data-paper-theme="${key}"]`);
    await until(`!!document.querySelector('.infinite-pm-surface.paper-theme-${key}')`, 'Theme missing: ' + key);
    await evaluate('new Promise(resolve => setTimeout(resolve, 400))');
    await until(`document.querySelector('.infinite-pm-page')?.dataset.paginationState === 'idle'`, 'Pagination failed');
  };
  await resize(1354);
  await tab('视图');
  await mode('Markdown');
  await until(`!!document.querySelector('.cm-content') && !!document.querySelector('.markdown-preview-pane')`, 'No preview');
  await shot('views');
  assert.equal(await evaluate(`document.querySelector('.markdown-preview-pane').innerText.trim()`), '');
  assert.equal(await evaluate(`document.querySelectorAll('.status-view').length`), 2);
  const split = `document.getElementById('markdown-splitter')`;
  const gutter = await evaluate(`(() => {
    const rect = document.querySelector('.markdown-editor-pane').getBoundingClientRect();
    return { x: rect.right + 4, y: rect.top + 110 };
  })()`);
  await send('Input.dispatchMouseEvent', {type:'mouseMoved', ...gutter});
  await send('Input.dispatchMouseEvent', {type:'mousePressed', ...gutter, button:'left', clickCount:1});
  await send('Input.dispatchMouseEvent', {type:'mouseMoved', x:gutter.x - 120, y:gutter.y, button:'left', buttons:1});
  await send('Input.dispatchMouseEvent', {type:'mouseReleased', x:gutter.x - 120, y:gutter.y, button:'left', clickCount:1});
  await until(`Number(${split}.value) < 45`, 'Cannot drag divider');
  const prior = await evaluate(`Number(${split}.value)`);
  await evaluate(`${split}.focus()`);
  await send('Input.dispatchKeyEvent', {type:'keyDown', key:'ArrowRight', code:'ArrowRight', windowsVirtualKeyCode:39});
  await send('Input.dispatchKeyEvent', {type:'keyUp', key:'ArrowRight', code:'ArrowRight', windowsVirtualKeyCode:39});
  await until(`Number(${split}.value) === ${prior+1}`, 'Keyboard ratio adjustment failed');
  await evaluate(`[...document.querySelectorAll('.view-options button')].find(b => b.textContent === '均分').click()`);
  await until(`${split}.value === '50'`, 'Ratio reset failed');
  await tab('布局');
  await shot('layout');
  await tab('排版');
  await shot('gallery');
  await resize(480);
  for (const label of ['布局','视图']) {
    await tab(label);
    await shot('small-' + label);
    const width = await evaluate(`document.querySelector('.ribbon-panel').scrollWidth`);
    assert.ok(width <= 480, label + ' overflowed: ' + width);
  }
  await resize(1354);
  await click('.explorer-activity[aria-label="文档大纲"]');
  await tab('排版');
  const news = readFileSync('examples/newspaper.md', 'utf8');
  const write = async text => {
    await evaluate("document.querySelector('.cm-content').focus()");
    for (const type of ['keyDown','keyUp']) await send('Input.dispatchKeyEvent', { type, key: 'a', code: 'KeyA', modifiers: 2 });
    await send('Input.insertText', { text });
    await until(`document.querySelector('#markdown-math-preview')?.innerText.includes(${JSON.stringify(text.trim().slice(-8))})`, 'Preview not ready');
    await mode('所见即所得');
    await until(`!!document.querySelector('.ProseMirror h1') && !document.querySelector('[data-slot="dialog-content"]')`, 'No heading');
    await evaluate("document.querySelector('.editor-surface').scrollTop = 0");
  };
  await write(news);
  await select('newspaper');
  await shot('newspaper');
  const columns = await evaluate(`(() => {
    const doc = document.querySelector('.ProseMirror');
    const h = doc.querySelector('h1').getBoundingClientRect();
    const paras = [...doc.querySelectorAll(':scope > p')];
    return { columns: getComputedStyle(doc).columnCount, drop: getComputedStyle(paras[0], '::first-letter').float,
      right: paras.some(p => [...p.getClientRects()].some(r => r.left > h.left + h.width / 2)) };
  })()`);
  assert.deepEqual(columns, { columns:'2', drop:'left', right:true });
  await select('humanities');
  await shot('humanities');
  await mode('Markdown');
  await until("!!document.querySelector('.cm-content')", 'No source');
  await write(readFileSync('examples/official.md', 'utf8'));
  await select('official');
  await shot('official');
  await mode('Markdown');
  await until("!!document.querySelector('.cm-content')", 'No source');
  const story = '# Across the River 河流周刊\n\n' +
    'On the first morning of spring, the old factory opened its doors. 一座城市的故事，在报纸的两栏之间延续。'.repeat(90)
    + '\n\n' + '## 城市观察\n\n窗外，河岸上的路灯渐次点亮。The last train crossed the river at midnight.\n\n'.repeat(45) + 'END OF STORY';
  await write(story);
  await select('newspaper');
  await until(`document.querySelectorAll('.ProseMirror .infinite-pm-page-gap').length >= 3`, 'No newspaper page breaks');
  const stats = await evaluate(`(() => {
    const root = document.querySelector('.ProseMirror');
    const start = root.getBoundingClientRect();
    const stride = 297*96/25.4 + 20;
    const gaps = [...root.querySelectorAll('.infinite-pm-page-gap')].map((gap, i) => {
      const rect = gap.getBoundingClientRect();
      return { span:rect.width / start.width, drift:rect.bottom - start.top - stride*(i+1) };
    });
    const firstBreak = Number(root.querySelector('.infinite-pm-page-gap').dataset.position);
    const renderer = document.createElement('section');
    renderer.className = 'document-renderer paged paper-theme paper-theme-newspaper';
    renderer.style.cssText = '--page-width:210mm;--page-height:297mm;--page-padding-top:19mm;--page-padding-bottom:19mm;--page-padding-left:18mm;--page-padding-right:18mm;--document-font-size:11pt;--document-line-height:1.55;--document-paragraph-spacing:7pt';
    renderer.innerHTML = '<div class="document-pagination-source markdown-rendered-html"></div><div data-document-pages></div>';
    const source = renderer.firstChild;
    for (const block of root.children) source.append(block.cloneNode(true));
    source.querySelectorAll('.infinite-pm-page-gap').forEach(g => g.remove());
    document.body.append(renderer);
    const result = window.InfiniteDocumentRenderer.paginate(renderer, false);
    const same = source.textContent === [...renderer.querySelectorAll('.document-flow .document-page-content')].map(c=>c.textContent).join('');
    const clipped = [...renderer.querySelectorAll('.document-flow .document-page-content')].some(c=>c.scrollWidth>c.clientWidth+1 || c.scrollHeight>c.clientHeight+1);
    renderer.remove();
    return { gaps, result, same, clipped, firstBreak };
  })()`);
  assert.ok(stats.firstBreak > 500, "First sheet has no article body");
  assert.ok(stats.gaps.every(g => g.span > .99 && Math.abs(g.drift) < 3), JSON.stringify(stats));
  assert.ok(stats.result.pages > 2 && stats.same && !stats.clipped, JSON.stringify(stats));
  assert.equal(await evaluate("window.InfiniteMarkdownEditor.getValue()"), story);
  return {ok:true, output, columns, stats};
}
