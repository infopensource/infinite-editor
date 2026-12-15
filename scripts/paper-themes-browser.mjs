import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

export async function testPaperThemes({ send, evaluate, until, output }) {
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  const choose = theme => evaluate(`(() => {
    const card = document.querySelector('[data-paper-theme="${theme}"]');
    if (card) return card.click();
    const menu = document.querySelector('.paper-theme-library select');
    menu.value = 'builtin:${theme}';
    menu.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  const markdown = readFileSync('examples/academic-paper.md', 'utf8');
  const tab = `document.querySelectorAll('.tabs-row button')`;
  await evaluate(`[...document.querySelectorAll('.status-view')].find(button => button.textContent.startsWith('Markdown')).click()`);
  await until(`!!document.querySelector('.cm-content')`, 'Source editor did not mount');
  await evaluate(`document.querySelector('.cm-content').focus()`);
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', code: 'KeyA', modifiers: 2 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', modifiers: 2 });
  await send('Input.insertText', { text: markdown });
  await evaluate(`[...document.querySelectorAll('.status-view')].find(button => button.textContent === '所见即所得').click()`);
  await until(`!!document.querySelector('.ProseMirror .paper-abstract') && document.querySelector('.ProseMirror').textContent.includes('参考文献')`, 'Abstract did not mount in rich mode');
  await evaluate(`[...${tab}].find(button => button.textContent === '排版').click()`);
  await until(`document.querySelectorAll('[data-paper-theme]').length === 6`, 'Theme gallery did not mount');
  await evaluate(`window.__themeHost = document.querySelector('.ProseMirror'); window.__themeMarkdown = window.InfiniteMarkdownEditor.getValue()`);
  const sizes = { official: '21.3333px', newspaper: '14.6667px', classic: '14.6667px', journal: '14px', humanities: '16px', 'physical-review': '14px', 'nature-article': '14.6667px', 'plos-manuscript': '16px', thesis: '16px' };
  for (const theme of Object.keys(sizes)) {
    await choose(theme);
    await until(`document.querySelector('.infinite-pm-surface').classList.contains('paper-theme-${theme}')`, `${theme} did not apply`);
    const state = await evaluate(`(() => {
      const host = document.querySelector('.ProseMirror');
      const style = getComputedStyle(host);
      return { size: style.fontSize, abstract: getComputedStyle(host.querySelector('.paper-abstract'), '::before').content, same: host === window.__themeHost, content: window.InfiniteMarkdownEditor.getValue() === window.__themeMarkdown };
    })()`);
    if (state.size !== sizes[theme] || !state.same || !state.content) throw new Error(JSON.stringify({ theme, state }));
    if (!state.abstract.includes('研究摘要')) throw new Error(JSON.stringify(state));
  }
  await evaluate(`document.querySelector('[data-paper-theme="humanities"]').click()`);
  await until(`document.querySelector('.infinite-pm-surface.paper-theme-humanities') !== null`, 'Humanities theme did not apply');
  const layout = await evaluate(`(() => {
    const math = document.querySelector('.ProseMirror .math-inline');
    const paragraph = math.closest('p');
    const style = getComputedStyle(paragraph);
    return { align: style.textAlign, indent: getComputedStyle(math).textIndent,
      gutter: getComputedStyle(math).marginInlineStart, heading: getComputedStyle(document.querySelector('.ProseMirror h2')).textWrapStyle };
  })()`);
  if (!['start', 'left'].includes(layout.align) || layout.indent !== '0px' || layout.gutter !== '0px' || layout.heading !== 'balance') {
    throw new Error(`Uneven paragraph typography: ${JSON.stringify(layout)}`);
  }

  await evaluate("[...document.querySelectorAll('.tabs-row button')].find(button => button.textContent === '开始').click()");
  await until("!!document.querySelector('[data-paragraph-alignment]')", 'Alignment ribbon did not mount');
  await evaluate("window.InfiniteWysiwygEditor.navigateHeading('infinite-prosemirror-host', 0)");
  await until("document.querySelector('[data-paragraph-alignment=center]').getAttribute('aria-pressed') === 'true'", 'The centered heading was reported as left aligned');
  await evaluate("window.InfiniteWysiwygEditor.search('infinite-prosemirror-host', '设文档包含')");
  await until("document.querySelector('[data-paragraph-alignment=left]').getAttribute('aria-pressed') === 'true'", 'The left aligned paragraph was not reported accurately');
  await evaluate("[...document.querySelectorAll('.tabs-row button')].find(button => button.textContent === '排版').click()");
  await until("!!document.querySelector('.paper-theme-import input')", 'Theme ribbon did not remount');
  const { root } = await send('DOM.getDocument');
  const { nodeId } = await send('DOM.querySelector', { nodeId: root.nodeId, selector: '.paper-theme-import input' });
  await send('DOM.setFileInputFiles', { nodeId, files: [resolve('examples/themes/field-notes.ietheme')] });
  await until(`document.querySelector('.infinite-pm-surface.paper-theme-custom')?.lang === 'en'`, 'Custom theme was not imported/applied');
  await until(`document.querySelector('.paper-theme-library select').value === 'field-notes'`, 'Imported theme was not registered in the gallery');
  await until(`JSON.parse(localStorage.getItem('infinite-editor.paper-themes.v1') || '[]').some(theme => theme.id === 'field-notes')`, 'Imported theme was not persisted');
  await evaluate(`document.querySelector('[data-paper-theme="thesis"]').click()`);
  await until(`document.querySelector('.infinite-pm-surface.paper-theme-thesis') !== null`, 'Built-in preset did not replace custom');
  await evaluate(`(() => {
    const select = document.querySelector('.paper-theme-library select');
    select.value = 'field-notes';
    select.dispatchEvent(new Event('change', { bubbles:true }));
  })()`);
  await until(`document.querySelector('.infinite-pm-surface.paper-theme-custom') !== null`, 'Saved custom theme could not be reapplied');
  await send('HeapProfiler.collectGarbage');
  const before = await send('Runtime.getHeapUsage');
  const themes = Object.keys(sizes);
  for (let index = 0; index < 32; index++) {
    const theme = themes[index % themes.length];
    await choose(theme);
    await until(`document.querySelector('.infinite-pm-surface').classList.contains('paper-theme-${theme}')`, 'Repeated theme switch failed');
  }
  await send('HeapProfiler.collectGarbage');
  const after = await send('Runtime.getHeapUsage');
  if (after.usedSize - before.usedSize > 10 * 1024 * 1024) throw new Error('Theme switching retained more than 10 MiB');
  await evaluate(`document.querySelector('[data-paper-theme="thesis"]').click()`);
  await until(`document.querySelector('.infinite-pm-surface.paper-theme-thesis') !== null`, 'Thesis theme did not apply');
  await evaluate(`[...document.querySelectorAll('.status-view')].find(button => button.textContent.startsWith('Markdown')).click()`);
  await until(`!!document.querySelector('#markdown-math-preview .paper-abstract') && !!document.querySelector('.markdown-preview-pane.paper-theme-thesis')`, 'Theme was not applied to the source preview');
  await evaluate(`[...document.querySelectorAll('.status-view')].find(button => button.textContent === '所见即所得').click()`);
  await until(`!!document.querySelector('.ProseMirror .paper-abstract')`, 'Abstract was lost on mode round trip');
  const rich = '.infinite-pm-host > .ProseMirror[contenteditable=true]';
  const ribbon = (name, label) => `[...document.querySelectorAll('${name} button')].find(button => button.textContent.trim().endsWith(${JSON.stringify(label)}))`;
  const insertAbstract = async () => {
    await evaluate(`${ribbon('.tabs-row', '插入')}.click()`);
    await until(`!!${ribbon('.ribbon-panel', '摘要')}`, 'Insert abstract command not present');
    await evaluate(`${ribbon('.ribbon-panel', '摘要')}.click()`);
  };

  await insertAbstract();
  await until(`document.querySelectorAll('${rich} .paper-abstract').length === 2`, 'Rich abstract insert failed');
  if (!await evaluate(`!!document.getSelection().anchorNode?.parentElement?.closest('.paper-abstract')`)) throw new Error('Rich insertion did not place the caret inside the abstract');
  const title = '结果 "A" & <B>';
  await evaluate(`[...document.querySelectorAll('${rich} .paper-abstract-edit')].find(button => !button.closest(".paper-abstract").dataset.abstractTitle).click()`);
  await until(`document.activeElement?.classList.contains('paper-abstract-title-input')`, 'Title input did not receive focus');
  await send('Input.insertText', { text: title });
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', windowsVirtualKeyCode: 13 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', windowsVirtualKeyCode: 13 });
  const escaped = '&quot;A&quot; &amp; &lt;B&gt;';
  await until(`window.InfiniteMarkdownEditor.getValue().includes(${JSON.stringify(escaped)})`, 'Edited title was not saved as Markdown');
  const command = name => evaluate(`window.InfiniteWysiwygEditor.command('infinite-prosemirror-host', '${name}')`);
  await command('undo');
  await until(`!window.InfiniteMarkdownEditor.getValue().includes(${JSON.stringify(escaped)}) && document.querySelectorAll('${rich} .paper-abstract').length === 2`, 'Title undo did not preserve the inserted abstract');
  await command('redo');
  await until(`window.InfiniteMarkdownEditor.getValue().includes(${JSON.stringify(escaped)})`, 'Title redo did not restore the edit');

  await evaluate(`[...document.querySelectorAll('.status-view')].find(button => button.textContent.startsWith('Markdown')).click()`);
  await until(`[...document.querySelectorAll('#markdown-math-preview [data-abstract-title]')].some(node => node.dataset.abstractTitle === ${JSON.stringify(title)})`, 'Preview did not render the edited title');
  await evaluate(`(() => {
    const editor = window.InfiniteMarkdownEditor;
    editor.setSelection('markdown-editor-host', editor.getValue().indexOf('本文探讨') + 1);
  })()`);
  await insertAbstract();
  await until(`document.querySelectorAll('#markdown-math-preview .paper-abstract').length === 3`, 'Source insertion did not leave the original abstract intact');
  const source = await evaluate(`window.InfiniteMarkdownEditor.getValue()`);
  const originalEnd = source.indexOf('</abstract>', source.indexOf('研究摘要'));
  if (originalEnd < 0 || !source.slice(originalEnd).includes('<abstract title="">')) throw new Error('Source insertion nested the abstract');
  await evaluate(`[...document.querySelectorAll('.status-view')].find(button => button.textContent === '所见即所得').click()`);
  await until(`document.querySelectorAll('${rich} .paper-abstract').length === 3`, 'Inserted abstracts were lost on mode switch');

  const richAuthor = '[contenteditable=true].ProseMirror .paper-authors';
  const dialog = '.paper-authors-dialog[open]';
  await until("document.querySelectorAll('" + richAuthor + "').length === 1", 'The authored byline did not round-trip');
  await evaluate("document.querySelector('" + richAuthor + " .paper-author-edit').click()");
  await until("!!document.querySelector('" + dialog + "')", 'Edit author dialog did not open');
  await evaluate("document.querySelector('" + dialog + " .paper-authors-row-actions button:nth-child(2)').click()");
  await evaluate("document.querySelector('" + dialog + " button[type=submit]').click()");
  await until("document.querySelector('" + richAuthor + " > p').textContent.startsWith('李杉')", 'Author order did not update');
  const reordered = await evaluate("document.querySelector('" + richAuthor + "').dataset.authorBody");
  if (!reordered.startsWith('<author name="李杉" affiliations="cs"') || !reordered.includes('林晨" affiliations="cs, lab"')) {
    throw new Error('Reordering authors changed an affiliation ID');
  }

  async function addAuthor(name, rejectUnknown = false) {
    await until(`!!${ribbon('.ribbon-panel', '作者')}`, 'Author ribbon command not present');
    await evaluate(`${ribbon('.ribbon-panel', '作者')}.click()`);
    await until("!!document.querySelector('" + dialog + "')", 'Add author dialog did not open');
    await evaluate(`document.querySelector('${dialog} input[name=name]').value = ${JSON.stringify(name)}`);
    if (rejectUnknown) {
      await evaluate("document.querySelector('" + dialog + " input[name=affiliations]').value = 'unknown'");
      await evaluate("document.querySelector('" + dialog + " button[type=submit]').click()");
      await until("document.querySelector('" + dialog + " [role=alert]')?.textContent.includes('unknown')", 'Invalid affiliation was accepted');
      await evaluate("document.querySelector('" + dialog + " input[name=affiliations]').value = ''");
    }
    await evaluate("document.querySelector('" + dialog + " button[type=submit]').click()");
    await until("!document.querySelector('" + dialog + "')", 'Author dialog did not save');
  }
  await evaluate("window.InfiniteWysiwygEditor.navigateHeading('infinite-prosemirror-host', 0)");
  await addAuthor('Rich Author', true);
  await until("document.querySelectorAll('" + richAuthor + "').length === 2", 'Rich author insertion failed');
  await until(`window.InfiniteMarkdownEditor.getValue().includes('<author name="Rich Author" />')`, 'Rich author data did not reach Markdown');
  await evaluate("[...document.querySelectorAll('.status-view')].find(button => button.textContent.startsWith('Markdown')).click()");
  await until("!!document.querySelector('#markdown-math-preview .paper-authors')", 'Author byline was missing from source preview');
  await evaluate("window.InfiniteMarkdownEditor.setSelection('markdown-editor-host', 3)");
  await addAuthor('Source Author');
  await until("document.querySelectorAll('#markdown-math-preview .paper-authors').length === 3", 'Source author insertion failed');
  await evaluate("[...document.querySelectorAll('.status-view')].find(button => button.textContent === '所见即所得').click()");
  await until("document.querySelectorAll('" + richAuthor + "').length === 3", 'Author bylines were lost on mode switch');
  await evaluate(`${ribbon('.tabs-row', '排版')}.click()`);
  await until(`document.querySelector('.infinite-pm-page')?.dataset.paginationState === 'idle'`, 'Final paper layout did not settle');
  const pagination = await evaluate(`(() => {
    const root = document.createElement('section');
    root.className = 'document-renderer paged paper-theme paper-theme-classic';
    root.style.cssText = '--page-width:210mm;--page-height:100mm;--page-padding-top:15mm;--page-padding-bottom:15mm;--page-padding-left:25mm;--page-padding-right:25mm;--document-font-family:serif;--document-font-size:11pt;--document-line-height:1.5;--document-paragraph-spacing:6pt;';
    const text = 'A long abstract must preserve every word when it continues across multiple pages. '.repeat(100);
    const source = document.createElement('div');
    source.className = 'document-pagination-source markdown-rendered-html';
    const abstract = document.createElement('section');
    abstract.className = 'paper-abstract';
    abstract.dataset.paperAbstract = 'true';
    const paragraph = document.createElement('p');
    paragraph.textContent = text;
    abstract.append(paragraph); source.append(abstract);
    const flow = document.createElement('div'); flow.dataset.documentPages = 'true';
    root.append(source, flow); document.body.append(root);
    try {
      const result = window.InfiniteDocumentRenderer.paginate(root, false);
      const content = flow.textContent === text;
      const continued = flow.querySelectorAll('[data-split-continuation]').length;
      source.innerHTML = '<p style="height:240px">Body before the byline</p>'
        + '<section class="paper-author" data-paper-author="true"><p>Lin Chen and Sam Lee</p><p>Example University</p></section>';
      const byline = window.InfiniteDocumentRenderer.paginate(root, false);
      const authorsTogether = byline.pages === 2 && !flow.firstElementChild.querySelector('.paper-author')
        && flow.lastElementChild.querySelector('.paper-author')?.children.length === 2;
      return { ...result, content, continued, authorsTogether };
    } finally { root.remove(); }
  })()`);
  if (!pagination.ok || pagination.pages < 2 || pagination.oversized || !pagination.content || !pagination.continued || !pagination.authorsTogether) throw new Error(JSON.stringify(pagination));
  await evaluate(`document.querySelector('.ProseMirror h1').scrollIntoView({ block: 'start' }); new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))`);
  const screenshot = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(output, 'paper-themes.png'), Buffer.from(screenshot.data, 'base64'));
  return { ok: true, checks: ['six featured templates and four journal styles', 'semantic editable abstract', 'font sizes and abstract labels', 'editor node and Markdown preserved', '32 theme switches retain less than 10 MiB', 'source preview and rich-mode round trip', 'long abstract pagination preserves all text', 'insert and edit abstract in both editor modes', 'title undo and redo', 'math spacing respects left-aligned paragraphs', 'bounded third-party import and reuse', 'structured author insertion and round-trip in both modes', 'editing and reordering retain affiliation IDs and validate missing units'], heapGrowthBytes: after.usedSize - before.usedSize, screenshot: join(output, 'paper-themes.png') };
}
