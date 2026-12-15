import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

export async function testResponsiveWorkspace({ send, evaluate, until, output }) {
  const resize = async (width, height = 768) => {
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await evaluate(`document.querySelector('.title-right').hidden = false`);
    await evaluate(`new Promise(resolve => setTimeout(resolve, 200))`);
  };
  const fits = `(() => {
    const viewport = document.querySelector('.editor-surface:not(.markdown-mode)');
    const page = viewport?.querySelector('.infinite-pm-page');
    if (!page) return false;
    const p = page.getBoundingClientRect(), v = viewport.getBoundingClientRect();
    return p.left >= v.left - 1 && p.right <= v.right + 1 && viewport.scrollWidth <= viewport.clientWidth + 1;
  })()`;
  const checks = [];
  await until("document.querySelector('.file-sidebar').dataset.panel === 'outline'", 'Expected the outline at startup');
  await evaluate(`document.querySelector('.explorer-activity[aria-label="文档大纲"]').click()`);
  for (const [width, height] of [[1360, 768], [1000, 680], [680, 768], [480, 360]]) {
    await resize(width, height);
    await until(fits, `Paper is clipped at ${width}×${height}`);
    const overflow = await evaluate(`(() => {
      const ribbon = document.querySelector('.home-ribbon');
      return ribbon.scrollWidth - ribbon.clientWidth;
    })()`);
    if (overflow > 1) throw new Error(`Home toolbar overflows by ${overflow}px at ${width}`);
    const chrome = await evaluate(`(() => {
      const selectors = ['#title-auto-save', '#title-save', '.doc-title-trigger', '.title-center', '.window-btn.close', '.status-right', '.status-count', '.document-workspace'];
      return selectors.map(selector => {
        const rect = document.querySelector(selector).getBoundingClientRect();
        return { selector, left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
      });
    })()`);
    if (chrome.some(rect => rect.left < 0 || rect.right > width || rect.top < 0 || rect.bottom > height)) {
      throw new Error(`Chrome is clipped at ${width}×${height}: ${JSON.stringify(chrome)}`);
    }
    for (let i = 1; i < 5; i++) {
      if (chrome[i].left < chrome[i - 1].right - 1) throw new Error(`Title controls overlap at ${width}: ${JSON.stringify(chrome)}`);
    }
    await evaluate(`document.querySelector('.explorer-activity[aria-label="文档大纲"]').click()`);
    await until(`document.querySelector('.file-sidebar').dataset.panel === 'outline'`, 'Sidebar did not open');
    await until(fits, `Paper is clipped with sidebar at ${width}`);
    // A dragged sidebar width must also trigger fitting, even though the
    // workspace itself has the same outer dimensions.
    await evaluate(`document.querySelector('.file-sidebar').style.setProperty('--ie-sidebar-width', '300px')`);
    await until(fits, `Paper is clipped after sidebar resize at ${width}`);
    const screenshot = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(output, `workspace-${width}.png`), Buffer.from(screenshot.data, 'base64'));
    await evaluate(`document.querySelector('.explorer-activity[aria-label="文档大纲"]').click()`);
    await until(`document.querySelector('.file-sidebar').dataset.panel === 'closed'`, 'Sidebar did not close');
    checks.push(`${width}×${height}: chrome, fitted paper, sidebar toggle and resize`);
  }
  await evaluate(`document.querySelector('.zoom-text').click()`);
  await until(`document.querySelector('.zoom-slider').value === '100' && document.querySelector('.status-fit-width').getAttribute('aria-pressed') === 'false'`, 'Manual zoom did not exit fitting');
  await resize(680);
  if (!await evaluate(`document.querySelector('.zoom-slider').value === '100'`)) throw new Error('Resize overwrote manual zoom');
  await evaluate(`document.querySelector('.status-fit-width').click()`);
  await until(fits, 'Fit width did not resume');
  const markdown = await evaluate(`window.InfiniteMarkdownEditor.getValue()`);
  await evaluate(`[...document.querySelectorAll('.status-view')].find(button => button.textContent.startsWith('Markdown')).click()`);
  await until(`!!document.querySelector('.editor-surface.markdown-mode') && !!document.querySelector('.cm-content')`, 'Source mode did not mount');
  await resize(480, 360);
  await evaluate(`[...document.querySelectorAll('.status-view')].find(button => button.textContent === '所见即所得').click()`);
  await until(`!!document.querySelector('.ProseMirror') && !document.querySelector('.editor-surface.markdown-mode')`, 'Rich mode did not return');
  await until(fits, 'Fit width did not survive mode switch');
  await evaluate(`[...document.querySelectorAll('.tabs-row button')].find(button => button.textContent === '文件').click()`);
  await until(`!!document.getElementById('file-new')`, 'File tab did not mount');
  await evaluate(`[...document.querySelectorAll('.tabs-row button')].find(button => button.textContent === '开始').click()`);
  await until(fits, 'Fit width did not survive File tab');
  if (!await evaluate(`window.InfiniteMarkdownEditor.getValue() === ${JSON.stringify(markdown)}`)) throw new Error('Fitting changed document content');
  checks.push('manual zoom preserved on resize', 'fit resumes', 'source mode and File tab round trips preserve fitting and content');
  return { ok: true, checks, output };
}

export async function testExplorerLayout({ send, evaluate, until, output }) {
  const resize = async (width, height) => {
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await evaluate(`document.querySelector('.title-right').hidden = false`);
  };
  const layout = () => evaluate(`(() => {
    const rect = selector => { const r = document.querySelector(selector).getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height, bottom: r.bottom }; };
    return { panes: rect('.explorer-files'), package: rect('#package-browser'), workspace: rect('.explorer-workspace'), splitter: rect('#explorer-pane-resize'), search: rect('.title-center') };
  })()`);
  const click = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  await resize(1000, 680);
  await click('.explorer-activity[aria-label="资源管理器"]');
  await until(`document.querySelector('.explorer-files').clientHeight > 100`, 'Explorer did not mount');
  const before = await layout();
  if (before.search.width > 280) throw new Error('Search still occupies too much title bar space');
  const x = before.splitter.x + before.splitter.width / 2, y = before.splitter.y + before.splitter.height / 2;
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y: y - 60, button: 'left', buttons: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y: y - 60, button: 'left', clickCount: 1 });
  await until(`document.querySelector('#package-browser').getBoundingClientRect().height < ${before.package.height - 40}`, 'Dragging did not resize explorer sections');
  const dragged = await layout();
  if (Math.abs(dragged.package.height + dragged.workspace.height + dragged.splitter.height - dragged.panes.height) > 2) throw new Error('Resized sections do not fit the sidebar');
  await evaluate(`document.getElementById('explorer-pane-resize').focus()`);
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 });
  await until(`document.querySelector('#package-browser').getBoundingClientRect().height > ${dragged.package.height + 10}`, 'Keyboard resize did not work');
  const adjusted = await layout();
  await click('#explorer-folder-toggle');
  await until(`document.getElementById('explorer-folder-toggle').getAttribute('aria-expanded') === 'false' && !document.getElementById('explorer-folder-content')`, 'Empty workspace section did not collapse');
  const collapsed = await layout();
  if (collapsed.workspace.height > 32 || collapsed.package.height < collapsed.panes.height - 33) throw new Error('Collapsed workspace did not release its space');
  await click('#explorer-folder-toggle');
  await until(`!!document.getElementById('explorer-folder-content')`, 'Workspace did not expand');
  const restored = await layout();
  if (Math.abs(restored.package.height - adjusted.package.height) > 2) throw new Error('Collapsing reset the split position');
  await click('#package-browser .explorer-section-heading');
  await until(`document.getElementById('package-browser').dataset.expanded === 'false'`, 'Package did not collapse');
  const upperCollapsed = await layout();
  if (upperCollapsed.package.height > 32 || upperCollapsed.workspace.height < upperCollapsed.panes.height - 33) throw new Error('Workspace did not fill the space after collapsing package');
  await click('#explorer-folder-toggle');
  await until(`document.querySelector('.explorer-files').dataset.folderOpen === 'false'`, 'Both sections did not collapse');
  const bothCollapsed = await layout();
  if (bothCollapsed.package.height > 32 || bothCollapsed.workspace.height > 32) throw new Error('Collapsed headings stretch into empty space');
  await click('#package-browser .explorer-section-heading');
  await click('#explorer-folder-toggle');
  await until(`document.querySelector('.explorer-files').dataset.folderOpen === 'true' && document.getElementById('package-browser').dataset.expanded === 'true'`, 'Sections did not reopen');
  await evaluate(`document.getElementById('title-search').focus()`);
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'f', code: 'KeyF', modifiers: 2, windowsVirtualKeyCode: 70 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'f', code: 'KeyF', modifiers: 2, windowsVirtualKeyCode: 70 });
  await until(`!document.getElementById('title-search-panel').hidden`, 'Search panel did not open');
  for (const [width, height] of [[1000, 680], [680, 600], [480, 360]]) {
    await resize(width, height);
    await until(`(() => {
      const panel = document.getElementById('title-search-panel').getBoundingClientRect();
      const heading = document.getElementById('explorer-folder-toggle').getBoundingClientRect();
      const area = document.querySelector('.explorer-files').getBoundingClientRect();
      return panel.left >= 0 && panel.right <= innerWidth && heading.y >= area.y && heading.bottom <= area.bottom + 1;
    })()`, `Search or sidebar headings clipped at ${width}×${height}`);
  }
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await resize(1000, 680);
  const screenshot = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(output, 'explorer-layout.png'), Buffer.from(screenshot.data, 'base64'));
  return { ok: true, checks: ['compact title search', 'pointer resize', 'keyboard resize', 'empty workspace collapse', 'split restored on expand', 'package collapse fills workspace', 'both headings compact', 'search and sidebar fit narrow/short windows'], output };
}
