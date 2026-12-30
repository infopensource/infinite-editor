import { createServer } from 'node:http';
import { readFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { resolve, join, extname, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';

const root = resolve('target/dx/infinite-editor/debug/web/public');
const missing = [];
const output = mkdtempSync(join(tmpdir(), 'infinite-file-actions-'));
const server = createServer(async (request, response) => {
  const path = resolve(root, '.' + new URL(request.url, 'http://localhost').pathname);
  if (path !== root && !path.startsWith(root + sep)) { response.writeHead(403).end(); return; }
  try {
    const file = path === root ? join(root, 'index.html') : path;
    const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.otf': 'font/otf', '.ttf': 'font/ttf' };
    const content = readFileSync(file);
    response.writeHead(200, { 'Content-Type': mime[extname(file)] ?? 'application/octet-stream' });
    response.end(content);
  } catch { if (!request.url.startsWith('/_dioxus') && request.url !== '/favicon.ico') missing.push(request.url); response.writeHead(404).end(); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = spawn(process.env.CHROMIUM || 'chromium', [
  '--headless', '--no-sandbox', '--disable-gpu', '--no-first-run', '--remote-debugging-pipe',
  `--user-data-dir=${join(output, 'profile')}`,
], { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] });
let sequence = 0, buffer = '', stderr = '';
const pending = new Map(), exceptions = [];
function rejectAll(error) {
  for (const entry of pending.values()) { clearTimeout(entry.timer); entry.reject(error); }
  pending.clear();
}
browser.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-4000); });
browser.on('error', rejectAll);
browser.on('exit', () => rejectAll(new Error(stderr || 'Browser exited')));
browser.stdio[3].on('error', rejectAll);
browser.stdio[4].on('error', rejectAll);
browser.stdio[4].setEncoding('utf8');
browser.stdio[4].on('data', chunk => {
  buffer += chunk;
  let end;
  while ((end = buffer.indexOf('\0')) !== -1) {
    const message = JSON.parse(buffer.slice(0, end)); buffer = buffer.slice(end + 1);
    if (message.method === 'Runtime.exceptionThrown') exceptions.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
    const entry = pending.get(message.id);
    if (!entry) continue;
    pending.delete(message.id); clearTimeout(entry.timer);
    if (message.error) entry.reject(new Error(message.error.message)); else entry.resolve(message.result);
  }
});
function send(method, params = {}, sessionId) {
  return new Promise((resolve, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`Timed out: ${method}; browser stderr: ${stderr}`)); }, 15000);
    pending.set(id, { resolve, reject, timer });
    browser.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + '\0');
  });
}
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
try {
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  await send('Runtime.enable', {}, sessionId);
  await send('Page.enable', {}, sessionId);
  await send('Emulation.setDeviceMetricsOverride', { width: 1000, height: 800, deviceScaleFactor: 1, mobile: false }, sessionId);
  const evaluate = async expression => {
    let result;
    try { result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId); }
    catch (error) { throw new Error(`${error.message}: ${expression.slice(0, 300)}`); }
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? 'Evaluation failed');
    return result.result.value;
  };
  const until = async (expression, message) => {
    for (let i = 0; i < 120; i++) { if (await evaluate(expression)) return; await pause(50); }
    throw new Error(message + ': ' + exceptions.join('\n') + JSON.stringify({missing, dom: await evaluate(`({body: document.body.innerText.slice(-1800), markdown: window.InfiniteMarkdownEditor?.getValue(), trap: typeof window.createFocusTrap, scripts: [...document.scripts].map(s=>s.src)})`)}));
  };

  await send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/` }, sessionId);
  await until(`!!document.querySelector('.ProseMirror') && !!window.InfiniteMarkdownEditor?.getSnapshot() && !document.querySelector('[data-slot="dialog-content"]')`, 'Editor did not initialize');
  if (process.argv.includes('--history')) {
    await evaluate("document.querySelector('.ProseMirror').focus()");
    await send('Input.insertText', { text: '历史测试' }, sessionId);
    await until("window.InfiniteMarkdownEditor.getValue().includes('历史测试')", 'Edit missing');
    await evaluate("document.querySelector('#title-history').click()");
    await until("!!document.querySelector('dialog.document-history[open]')", 'History did not open');
    await evaluate("[...document.querySelectorAll('.document-history button')].find(b=>b.textContent==='恢复此版本').click()");
    await until("!document.querySelector('.ProseMirror').textContent.includes('历史测试')", 'Restore failed');
    await evaluate("document.querySelector('#title-undo').click()");
    await until("document.querySelector('.ProseMirror').textContent.includes('历史测试')", 'Undo restore failed');
    await evaluate("document.querySelector('.ProseMirror').focus()");
    for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', {
      type, key: 'Z', code: 'KeyZ', modifiers: 10, windowsVirtualKeyCode: 90,
    }, sessionId);
    await until("!document.querySelector('.ProseMirror').textContent.includes('历史测试')", 'Ctrl+Shift+Z failed');
    if (exceptions.length || missing.length) throw new Error(JSON.stringify({ exceptions, missing }));
    console.log('History restore, undo and Ctrl+Shift+Z passed');
  } else if (process.argv.includes('--shortcuts')) {
    const { testShortcuts } = await import('./shortcuts-browser.mjs');
    const result = await testShortcuts({ send: (method, params) => send(method, params, sessionId), evaluate, until, output });
    if (exceptions.length || missing.length) throw new Error(JSON.stringify({ exceptions, missing }));
    console.log(JSON.stringify(result, null, 2));
  } else if (process.argv.includes('--references')) {
    const { testReferences } = await import('./references-browser.mjs');
    const result = await testReferences({ send: (method, params) => send(method, params, sessionId), evaluate, until, output });
    if (exceptions.length || missing.length) throw new Error(JSON.stringify({ exceptions, missing }));
    console.log(JSON.stringify(result, null, 2));
  } else if (process.argv.includes('--templates')) {
    const { testTemplates } = await import('./templates-browser.mjs');
    const result = await testTemplates({ send: (method, params) => send(method, params, sessionId), evaluate, until, output });
    if (exceptions.length || missing.length) throw new Error(JSON.stringify({ exceptions, missing }));
    console.log(JSON.stringify(result, null, 2));
  } else if (process.argv.includes('--text-insert')) {
    const { testTextInsert } = await import('./text-insert-browser.mjs');
    const result = await testTextInsert({ send: (method, params) => send(method, params, sessionId), evaluate, until, output });
    if (exceptions.length || missing.length) throw new Error(JSON.stringify({ exceptions, missing }));
    console.log(JSON.stringify(result, null, 2));
  } else if (process.argv.includes('--ribbon')) {
    const { testRibbon } = await import('./ribbon-browser.mjs');
    const result = await testRibbon({ send: (method, params) => send(method, params, sessionId), evaluate, until, output });
    if (exceptions.length || missing.length) throw new Error(JSON.stringify({ exceptions, missing }));
    console.log(JSON.stringify(result, null, 2));
  } else if (process.argv.includes('--explorer-layout')) {
    const { testExplorerLayout } = await import('./responsive-browser.mjs');
    const result = await testExplorerLayout({ send: (method, params) => send(method, params, sessionId), evaluate, until, output });
    if (exceptions.length || missing.length) throw new Error(JSON.stringify({ exceptions, missing }));
    console.log(JSON.stringify(result, null, 2));
  } else if (process.argv.includes('--package-explorer')) {
    const { testPackageExplorer } = await import('./package-explorer-browser.mjs');
    const result = await testPackageExplorer({ send: (method, params) => send(method, params, sessionId), evaluate, until, output });
    if (exceptions.length || missing.length) throw new Error(JSON.stringify({ exceptions, missing }));
    console.log(JSON.stringify(result, null, 2));
  } else if (process.argv.includes('--responsive')) {
    const { testResponsiveWorkspace } = await import('./responsive-browser.mjs');
    const result = await testResponsiveWorkspace({ send: (method, params) => send(method, params, sessionId), evaluate, until, output });
    if (exceptions.length || missing.length) throw new Error(JSON.stringify({ exceptions, missing }));
    console.log(JSON.stringify(result, null, 2));
  } else if (process.argv.includes('--tables')) {
    const { testTableEditor } = await import('./table-editor-browser.mjs');
    const result = await testTableEditor({ send: (method, params) => send(method, params, sessionId), evaluate, until, output });
    if (exceptions.length) throw new Error(exceptions.join('\n'));
    console.log(JSON.stringify(result, null, 2));
  } else if (process.argv.includes('--paper-presets')) {
    const { testPaperPresets } = await import('./paper-presets-browser.mjs');
    const result = await testPaperPresets({ send: (method, params) => send(method, params, sessionId), evaluate, until, output });
    if (exceptions.length || missing.length) throw new Error(JSON.stringify({ exceptions, missing }));
    console.log(JSON.stringify(result, null, 2));
  } else if (process.argv.includes('--paper-themes')) {
    const { testPaperThemes } = await import('./paper-themes-browser.mjs');
    const result = await testPaperThemes({ send: (method, params) => send(method, params, sessionId), evaluate, until, output });
    if (exceptions.length || missing.length) throw new Error(JSON.stringify({ exceptions, missing }));
    console.log(JSON.stringify(result, null, 2));
  } else if (process.argv.includes('--font-format')) {
    const host = 'infinite-prosemirror-host';
    await evaluate(`[...document.querySelectorAll('.tabs-row button')].find(button => button.textContent === '开始').click()`);
    await until(`!!document.getElementById('ribbon-font-family')`, 'Font controls did not mount');
    await evaluate(`document.querySelector('.ProseMirror').focus()`);
    await send('Input.insertText', { text: '字体测试 后文' }, sessionId);
    await evaluate(`window.InfiniteWysiwygEditor.search('${host}', '字体测试')`);
    const editControl = async (id, value) => {
      const point = await evaluate(`(() => { const input = document.getElementById('${id}'); const r = input.getBoundingClientRect(); return { x: r.left + 10, y: r.top + r.height / 2 }; })()`);
      for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 }, sessionId);
      for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: 'a', code: 'KeyA', modifiers: 2, windowsVirtualKeyCode: 65 }, sessionId);
      await send('Input.insertText', { text: value }, sessionId);
      for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 }, sessionId);
    };
    if (!await evaluate(`(() => { const group = document.querySelector('[aria-label="字符格式"]'); return group && !group.querySelector('input') && getComputedStyle(group.querySelector('.group-actions')).gridTemplateColumns.split(' ').length === 2; })()`)) throw new Error('Original character buttons were not restored');
    await editControl('ribbon-font-family', 'Carlito');
    await until(`window.InfiniteMarkdownEditor.getValue().includes('font-family:Carlito')`, 'Typed font family did not apply');
    const click = async selector => {
      const point = await evaluate(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
      for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 }, sessionId);
    };
    await click('[data-font-toggle]');
    await until(`document.querySelectorAll('#ribbon-font-options [role="option"]').length >= 3`, 'Explicit dropdown did not show bundled fonts');
    await click('[data-font-family="Noto Sans CJK SC"]');
    await until(`window.InfiniteMarkdownEditor.getValue().includes('font-family:Noto Sans CJK SC')`, 'Dropdown font did not apply to the preserved selection');
    const loaded = await evaluate(`Promise.all(['Noto Sans CJK SC', 'Noto Serif CJK SC', 'Carlito'].map(async family => {
      const faces = await document.fonts.load('16px "' + family + '"');
      return { family, loaded: faces.some(face => face.status === 'loaded') };
    }))`);
    if (loaded.some(font => !font.loaded)) throw new Error('Bundled font did not load: ' + JSON.stringify(loaded));
    await editControl('ribbon-font-size', '24');
    await until(`window.InfiniteMarkdownEditor.getValue().includes('font-size:24pt')`, 'Font size did not apply through the ribbon');
    const saved = await evaluate(`window.InfiniteMarkdownEditor.getValue()`);
    if (!await evaluate(`(() => { const span = document.querySelector('.ProseMirror span[style*="font-size"]'); return span?.textContent === '字体测试' && getComputedStyle(span).fontSize === '32px' && getComputedStyle(span).fontFamily.includes('Noto Sans CJK SC'); })()`)) throw new Error('Formatting changed the wrong text or has the wrong computed style');
    await evaluate(`window.InfiniteWysiwygEditor.command('${host}', 'undo')`);
    await until(`!window.InfiniteMarkdownEditor.getValue().includes('font-size:24pt') && window.InfiniteMarkdownEditor.getValue().includes('font-family:Noto Sans CJK SC')`, 'Font size undo failed');
    await evaluate(`window.InfiniteWysiwygEditor.command('${host}', 'redo')`);
    await until(`window.InfiniteMarkdownEditor.getValue() === ${JSON.stringify(saved)}`, 'Font size redo failed');
    await evaluate(`[...document.querySelectorAll('.status-right button')].find(button => button.textContent.startsWith('Markdown')).click()`);
    await until(`!!document.querySelector('.cm-editor') && !document.querySelector('[data-slot="dialog-content"]')`, 'Source mode did not mount');
    await until(`document.querySelector('#markdown-math-preview span[style*="font-size"]')?.textContent === '字体测试'`, 'Rust preview did not preserve fonts');
    await evaluate(`[...document.querySelectorAll('.status-right button')].find(button => button.textContent === '所见即所得').click()`);
    await until(`!!document.querySelector('.ProseMirror span[style*="font-size"]') && !document.querySelector('[data-slot="dialog-content"]')`, 'Fonts did not survive the production Rust AST round trip');
    if (!await evaluate(`window.InfiniteMarkdownEditor.getValue() === ${JSON.stringify(saved)}`)) throw new Error('Switching modes changed the saved text');
    await evaluate(`window.InfiniteWysiwygEditor.search('${host}', '字体测试')`);
    await until(`document.getElementById('ribbon-font-family').value === 'Noto Sans CJK SC' && document.getElementById('ribbon-font-size').value === '24'`, 'Toolbar did not reflect restored fonts');
    await evaluate(`[...document.querySelectorAll('.tabs-row button')].find(button => button.textContent === '插入').click()`);
    await evaluate(`[...document.querySelectorAll('.tabs-row button')].find(button => button.textContent === '开始').click()`);
    await until(`document.getElementById('ribbon-font-size')?.value === '24'`, 'Toolbar did not refresh after changing tabs');
    if (exceptions.length) throw new Error(exceptions.join('\n'));
    const screenshot = await send('Page.captureScreenshot', { format: 'png' }, sessionId);
    writeFileSync(join(output, 'font-toolbar.png'), Buffer.from(screenshot.data, 'base64'));
    console.log(JSON.stringify({ ok: true, checks: ['original character layout restored', 'editable dropdown selection', 'all three bundled fonts loaded', 'native font controls preserve selection', 'font and size rendered', 'undo and redo', 'Rust preview and mode round trip', 'toolbar selection and tab refresh'], screenshot: join(output, 'font-toolbar.png') }));
  } else if (process.argv.includes('--editor-modes') || process.argv.includes('--scheduler')) {
    const sourceClick = `[...document.querySelectorAll('.status-right button')].find(button => button.textContent.startsWith('Markdown')).click()`;
    const richClick = `[...document.querySelectorAll('.status-right button')].find(button => button.textContent === '所见即所得').click()`;
    const sourceReady = `!!document.querySelector('.cm-editor') && !document.querySelector('[data-slot="dialog-content"]')`;
    const richReady = `!!document.querySelector('.ProseMirror') && document.querySelector('.infinite-pm-page')?.dataset.paginationState === 'idle' && !document.querySelector('[data-slot="dialog-content"]')`;
    const checks = [];
    for (let index = 0; index < 3; index++) {
      const richText = `所见即所得第${index}次输入`;
      await evaluate(`document.querySelector('.ProseMirror').focus()`);
      await send('Input.insertText', { text: richText }, sessionId);
      // Switch through the production callback before the 120 ms rich debounce.
      await evaluate(sourceClick);
      await until(sourceReady, 'Source editor did not mount');
      await until(`window.InfiniteMarkdownEditor.getValue().includes('${richText}') && document.querySelector('#markdown-math-preview')?.textContent.includes('${richText}')`, 'Rich edit did not reach source and preview');

      // Delay the normal Rust bridge update. Switching must carry the latest
      // source snapshot itself rather than rely on that event arriving first.
      await evaluate(`document.getElementById('markdown-document-bridge').addEventListener('input', event => event.stopPropagation())`);
      await evaluate(`document.querySelector('.cm-content').focus()`);
      const sourceText = `源码第${index}次输入`;
      await send('Input.insertText', { text: sourceText }, sessionId);
      await evaluate(richClick);
      await until(richReady, 'Rich editor did not mount');
      await until(`document.querySelector('.ProseMirror').textContent.includes('${sourceText}') && document.querySelector('.ProseMirror').textContent.includes('${richText}')`, 'Source edit did not reach rich mode');
      checks.push(`immediate bidirectional edits ${index + 1}`);
    }
    await evaluate(sourceClick);
    await until(sourceReady, 'Final source view did not mount');
    const finalText = await evaluate(`window.InfiniteMarkdownEditor.getValue()`);
    for (let index = 0; index < 3; index++) {
      if (!finalText.includes(`源码第${index}次输入`) || !finalText.includes(`所见即所得第${index}次输入`)) throw new Error('Repeated switches lost an edit');
    }
    if (process.argv.includes('--scheduler')) {
      await evaluate(`void (window.schedulerPrepared = window.InfiniteMarkdownEditor.beginModeSwitch('wysiwyg'))`);
      if (!await evaluate(`window.schedulerPrepared.ok && !!document.querySelector('.cm-content[contenteditable="true"]')`)) throw new Error('Preparation destroyed the live source editor');
      await evaluate(`document.querySelector('.cm-content').focus()`);
      await send('Input.insertText', { text: '准备之后的新输入' }, sessionId);
      if (!await evaluate(`window.InfiniteMarkdownEditor.commitModeSwitch(window.schedulerPrepared.switch_id).stale === true`)) throw new Error('An obsolete switch snapshot was accepted');
      if (!await evaluate(`!!document.querySelector('.cm-content') && window.InfiniteMarkdownEditor.getValue().includes('准备之后的新输入')`)) throw new Error('Rejecting a switch lost input');
      checks.push('stale switch rejected without destroying source');

      await evaluate(`${richClick}; ${richClick}`);
      await until(richReady, 'Repeated switch did not settle');
      await until(`window.InfiniteMarkdownEditor.schedulerStatus().transition === null`, 'Transition did not finish');
      const epoch = await evaluate(`window.InfiniteMarkdownEditor.schedulerStatus().viewEpoch`);
      await evaluate(sourceClick);
      await until(sourceReady, 'Cannot switch back to source');

      await evaluate(`(() => { window.schedulerRichApi = window.InfiniteWysiwygEditor; window.InfiniteWysiwygEditor = {
        ...window.schedulerRichApi, mount: () => ({ ok: false, error: 'injected rich mount failure' })
      }; })()`);
      await evaluate(richClick);
      await until(`${sourceReady} && document.querySelector('.status-state').textContent.includes('已恢复')`, 'Failed rich mount did not roll back');
      await evaluate(`void (window.InfiniteWysiwygEditor = window.schedulerRichApi)`);
      await evaluate(richClick);
      await until(richReady, 'Retry after rich mount failure did not recover');
      checks.push('rich mount failure rolls back and retries');

      await evaluate(`(() => { window.schedulerSourceMount = window.InfiniteMarkdownEditor.mount;
        window.InfiniteMarkdownEditor.mount = () => ({ ok: false, error: 'injected source mount failure' }); })()`);
      await evaluate(sourceClick);
      await until(`${richReady} && document.querySelector('.status-state').textContent.includes('已恢复')`, 'Failed source mount did not roll back');
      await evaluate(`void (window.InfiniteMarkdownEditor.mount = window.schedulerSourceMount)`);
      await until(`window.InfiniteMarkdownEditor.schedulerStatus().transition === null`, 'Failed transition left a scheduler lock');
      if (!await evaluate(`window.InfiniteMarkdownEditor.getValue().includes('准备之后的新输入') && window.InfiniteMarkdownEditor.schedulerStatus().viewEpoch > ${epoch}`)) throw new Error('Recovery lost text or reused a view epoch');
      checks.push('source mount failure rolls back', 'view epochs advance', 'no transition lock or lost edits');
    }
    if (exceptions.length || missing.length) throw new Error(JSON.stringify({ exceptions, missing }));
    console.log(JSON.stringify({ ok: true, checks: [...checks, 'source preview', 'delayed Rust bridge', 'all edits retained'] }));
  } else if (process.argv.includes('--note-settings')) {
    const tab = name => `[...document.querySelectorAll('.tabs-row button')].find(button => button.textContent === '${name}').click()`;
    const change = async (id, value) => {
      await evaluate(`(() => { const input = document.getElementById('${id}'); input.value = '${value}'; input.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    };
    const layout = async () => {
      await evaluate(tab('布局'));
      await until(`!!document.getElementById('document-default-note-kind') && !!document.querySelector('.ProseMirror')`, 'Layout did not mount');
    };
    const settings = async () => {
      await evaluate(tab('文件'));
      await until(`!!document.getElementById('file-new')`, 'File tab did not mount');
      await evaluate(`document.getElementById('file-settings').click()`);
      await until(`!!document.getElementById('global-default-note-kind')`, 'Global note setting is missing');
    };
    const globalDefault = async value => {
      await settings();
      await change('global-default-note-kind', value);
      await until(`localStorage.getItem('infinite-editor.default-note-kind') === '${value}'`, 'Global note preference was not persisted');
    };
    const effective = kind => `getComputedStyle(document.querySelector('.infinite-pm-surface')).getPropertyValue('--document-note-default').trim() === '${kind}'`;
    await layout();
    if (!await evaluate(`document.getElementById('document-default-note-kind').value === 'inherit'`)) throw new Error('New document does not inherit');
    await globalDefault('footnote');
    if (await evaluate(`!!document.querySelector('.title-dirty.is-dirty')`)) throw new Error('Global preference marked the document dirty');
    await layout();
    await until(effective('footnote'), 'Document did not inherit global footnote default');
    await change('document-default-note-kind', 'endnote');
    await until(effective('endnote'), 'Document endnote override did not apply');
    await globalDefault('endnote');
    await layout();
    await change('document-default-note-kind', 'footnote');
    await until(effective('footnote'), 'Document footnote override did not apply');
    await change('document-default-note-kind', 'inherit');
    await until(effective('endnote'), 'Resetting document inheritance did not apply global default');
    if (await evaluate(`!!document.querySelector('.title-dirty.is-dirty')`)) throw new Error('Returning to inheritance changed the blank document');
    await globalDefault('footnote');
    await send('Page.reload', {}, sessionId);
    await until(`!!document.querySelector('.ProseMirror') && ${effective('footnote')}`, 'Global default did not survive reload');
    if (await evaluate(`!!document.querySelector('.title-dirty.is-dirty')`)) throw new Error('Loading a global preference marked the document dirty');
    await evaluate(`[...document.querySelectorAll('.status-right button')].find(button => button.textContent.startsWith('Markdown')).click()`);
    await until(`!!document.querySelector('.cm-editor')`, 'Source editor did not mount');
    const markdown = '普通注释[^1]，显式尾注[^e1]，显式脚注[^f1]。\n\n[^1]: 跟随默认。\n\n[^e1]: 保持原位。\n\n[^f1]: 页底脚注。';
    await evaluate(`window.InfiniteMarkdownEditor.replaceAll(${JSON.stringify(markdown)}, 'source')`);
    await until(`window.InfiniteMarkdownEditor.getValue() === ${JSON.stringify(markdown)}`, 'Source update did not apply');
    await evaluate(`[...document.querySelectorAll('.status-right button')].find(button => button.textContent === '所见即所得').click()`);
    await until(`!!document.querySelector('[data-footnote-definition="1"][data-note-kind="footnote"]') && document.querySelector('.infinite-pm-page')?.dataset.paginationState === 'idle'`, 'Inherited note was not laid out as a footnote');
    const noteLabels = `[...document.querySelectorAll('#infinite-prosemirror-host .ProseMirror:not([aria-hidden=true]) [data-footnote-reference]')].map(n => n.textContent).join(',')`;
    await until(`${noteLabels} === '1,[e1],2'`, 'Inherited and explicit footnotes did not share a sequence');
    if (await evaluate(`!!document.querySelector('[data-footnote-definition="e1"][data-note-kind="footnote"]')`)) throw new Error('Global default overrode explicit endnote identifier');
    await globalDefault('endnote');
    await layout();
    await until(`document.querySelector('.infinite-pm-page')?.dataset.paginationState === 'idle' && !document.querySelector('[data-footnote-definition="1"][data-note-kind="footnote"]')`, 'Global endnote default did not restore original placement');
    if (!await evaluate(`!!document.querySelector('[data-footnote-definition="f1"][data-note-kind="footnote"]')`)) throw new Error('Global default overrode explicit footnote identifier');
    await until(`${noteLabels} === '[1],[e1],1'`, 'Changing note defaults did not renumber the remaining footnotes');
    if (!await evaluate(`window.InfiniteMarkdownEditor.getValue() === ${JSON.stringify(markdown)}`)) throw new Error('Changing note defaults rewrote Markdown');
    if (exceptions.length || missing.length) throw new Error(JSON.stringify({ exceptions, missing }));
    console.log(JSON.stringify({ ok: true, checks: ['global preference persistence', 'clean document stays clean', 'document overrides', 'reset inheritance', 'reload', 'effective footnote layout', 'explicit identifiers', 'Markdown preserved'] }));
  } else if (process.argv.includes('--close')) {
    // Exercise the production close callback in the web build. The desktop
    // close action is a no-op here, allowing assertions after an approved exit.
    const close = `document.querySelector('.window-btn.close').click()`;
    await evaluate(close);
    await pause(200);
    if (await evaluate(`!!document.getElementById('close-document-dialog')`)) throw new Error('Clean document prompted to save');
    await evaluate(`document.querySelector('.ProseMirror').focus()`);
    await send('Input.insertText', { text: '退出时必须保留的内容' }, sessionId);
    // Do not wait for the rich-text change debounce before closing.
    await evaluate(close);
    await until(`!!document.getElementById('close-document-dialog')`, 'Immediate close missed pending rich-text edits');
    await evaluate(close);
    await pause(100);
    if (await evaluate(`document.querySelectorAll('#close-document-dialog').length !== 1`)) throw new Error('Repeated close duplicated confirmation');
    if (!await evaluate(`document.getElementById('close-save').textContent === '保存并退出'`)) throw new Error('Wrong close action label');
    await evaluate(`document.getElementById('close-cancel').click()`);
    await until(`!document.getElementById('close-document-dialog')`, 'Cancel failed');
    if (!await evaluate(`window.InfiniteMarkdownEditor.getValue().includes('退出时必须保留的内容')`)) throw new Error('Cancel lost content');
    await evaluate(close);
    await until(`!!document.getElementById('close-save')`, 'Cannot reopen confirmation');
    await evaluate(`document.getElementById('close-save').click()`);
    await until(`document.getElementById('close-document-dialog')?.textContent.includes('不支持') && !document.getElementById('close-save').disabled`, 'Failed save dismissed confirmation');
    if (!await evaluate(`window.InfiniteMarkdownEditor.getValue().includes('退出时必须保留的内容')`)) throw new Error('Failed save lost content');
    await evaluate(`document.getElementById('close-cancel').click()`);
    await until(`!document.getElementById('close-document-dialog')`, 'Cannot cancel after save failure');
    await evaluate(`[...document.querySelectorAll('.tabs-row button')].find(button => button.textContent === '文件').click()`);
    await until(`!!document.getElementById('file-new')`, 'File tab did not mount');
    await evaluate(close);
    await until(`!!document.getElementById('close-document-dialog')`, 'File tab close missed unsaved document');
    if (await evaluate(`!!document.querySelector('#close-document-dialog .new-document-feedback')`)) throw new Error('Previous error leaked into new confirmation');
    await evaluate(`document.getElementById('close-discard').click()`);
    await until(`!document.getElementById('close-document-dialog')`, 'Discard did not approve exit');
    if (exceptions.length || missing.length) throw new Error(JSON.stringify({ exceptions, missing }));
    console.log(JSON.stringify({ ok: true, checks: ['clean close', 'immediate rich-text close', 'repeated close', 'cancel preserves content', 'save failure preserves content', 'File tab close', 'explicit discard'] }));
  } else {
  await until(`!!document.getElementById('title-auto-save')`, 'AutoSave did not mount');
  const toggle = `document.getElementById('title-auto-save')`;
  if (await evaluate(`${toggle}.disabled`)) throw new Error('AutoSave is disabled for an empty untitled document');
  await evaluate(`${toggle}.click()`);
  // This is a web build: an untitled document cannot be saved to a native
  // path. A failed initial save must leave AutoSave off and usable.
  await until(`${toggle}.getAttribute('aria-checked') === 'false' && !${toggle}.disabled && document.querySelector('.title-bar').dataset.saveStatus.includes('不支持')`, 'Failed web save incorrectly enabled AutoSave');
  const fileTab = `[...document.querySelectorAll('.tabs-row button')].find(button => button.textContent === '文件')`;
  const enterFile = async () => {
    await evaluate(`${fileTab}.click()`);
    await until(`!!document.getElementById('file-new')`, 'Missing New action');
  };
  const initialRevision = await evaluate(`window.InfiniteMarkdownEditor.getSnapshot().documentRevision`);
  await enterFile();
  await evaluate(`document.getElementById('file-new').click()`);
  await until(`!!document.querySelector('.ProseMirror') && window.InfiniteMarkdownEditor.getSnapshot().documentRevision > ${initialRevision}`, 'Blank New did not reset session');
  if (await evaluate(`!!document.getElementById('new-document-dialog')`)) throw new Error('Blank document prompted to discard');
  await evaluate(`document.querySelector('.doc-title-trigger').click()`);
  await until(`!!document.querySelector('.doc-title-input')`, 'Title input did not mount');
  await evaluate(`(() => { const input = document.querySelector('.doc-title-input'); input.value = '旧文档标题'; input.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }, sessionId);
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }, sessionId);
  await until(`document.querySelector('.doc-title-trigger')?.textContent.includes('旧文档标题')`, 'Rename did not apply');
  await evaluate(`document.querySelector('.ProseMirror').focus()`);
  await send('Input.insertText', { text: '需要保留的内容' }, sessionId);
  // Immediately leave the editor, exercising its final pending change.
  await enterFile();
  await evaluate(`document.getElementById('file-new').click()`);
  const dirtyTab = `[...document.querySelectorAll('.document-tab')].find(t => t.textContent.includes('旧文档标题'))`;
  const tabCount = `document.querySelectorAll('.document-tab').length`;
  const ready = `!!document.querySelector('.ProseMirror') && !document.querySelector('[data-slot="dialog-content"]')`;
  await until(`${tabCount} === 2 && ${ready} && window.InfiniteMarkdownEditor.getValue() === ''`, 'New did not open a second tab');
  if (!await evaluate(`${dirtyTab}.querySelector('[aria-label="有未保存修改"]') !== null && !window.InfiniteMarkdownEditor.historyStatus().undo`)) throw new Error('New tab inherited history or previous tab lost its dirty marker');
  await evaluate(`${dirtyTab}.querySelector('.document-tab-select').click()`);
  await until(`${ready} && document.querySelector('.ProseMirror').textContent.includes('需要保留的内容')`, 'Switch lost pending rich edits');
  if (!await evaluate(`window.InfiniteMarkdownEditor.historyStatus().undo`)) throw new Error('Switch lost undo history');
  const split = `[...document.querySelectorAll('.status-right button')].find(button => button.textContent.startsWith('Markdown'))`;
  await evaluate(`${split}.click()`);
  await until(`document.querySelector('.cm-content')?.textContent.includes('需要保留的内容') && !document.querySelector('[data-slot="dialog-content"]')`, 'Source mode did not load the draft');
  await enterFile();
  await evaluate(`[...document.querySelectorAll('.file-nav-item')].find(b => b.textContent.includes('新建 Markdown')).click()`);
  await until(`${ready} && ${tabCount} === 3 && document.querySelector('.document-tab.active').textContent.includes('.md')`, 'Markdown draft did not open');
  await evaluate(`document.querySelector('.ProseMirror').focus()`);
  await send('Input.insertText', { text: '独立 Markdown 草稿' }, sessionId);
  await evaluate(`document.querySelector('.window-btn.close').click()`);
  await until(`document.getElementById('close-document-dialog')?.textContent.includes('.md')`, 'Window close missed active Markdown changes');
  await evaluate(`document.getElementById('close-discard').click()`);
  await until(`document.getElementById('close-document-dialog')?.textContent.includes('旧文档标题')`, 'Window close missed a background draft');
  await evaluate(`document.getElementById('close-cancel').click()`);
  const sourceReady = `!!document.querySelector('.cm-content') && !document.querySelector('[data-slot="dialog-content"]')`;
  await until(`${sourceReady} && ${tabCount} === 3 && document.querySelector('#markdown-math-preview')?.textContent.includes('需要保留的内容')`, 'Cancel exit did not restore source mode and its preview');
  const closeDirtyTab = `${dirtyTab}.querySelector('.document-tab-close').click()`;
  await evaluate(closeDirtyTab);
  await until(`!!document.getElementById('new-document-dialog')`, 'Dirty tab closed without asking');
  await evaluate(`document.getElementById('new-save').click()`);
  await until(`document.getElementById('new-document-dialog')?.textContent.includes('不支持') && !document.getElementById('new-save').disabled`, 'Save failure dismissed tab');
  await evaluate(`document.getElementById('new-cancel').click()`);
  await until(`${sourceReady} && window.InfiniteMarkdownEditor.getValue().includes('需要保留的内容')`, 'Cancel close lost edits');
  await evaluate(closeDirtyTab);
  await until(`!!document.getElementById('new-discard')`, 'Cannot close tab after cancelling');
  await evaluate(`document.getElementById('new-discard').click()`);
  await until(`${tabCount} === 2 && ${ready} && !(${dirtyTab})`, 'Discard did not close only the selected tab');
  for (const width of [1200, 760, 520, 400]) {
    await send('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: false }, sessionId);
    // Include desktop window buttons when inspecting the production title bar.
    await evaluate(`document.querySelector('.title-right').hidden = false`);
    await pause(80);
    const fits = await evaluate(`(() => {
      const switchRect = ${toggle}.getBoundingClientRect();
      const save = document.getElementById('title-save').getBoundingClientRect();
      const close = document.querySelector('.window-btn.close').getBoundingClientRect();
      return switchRect.left >= 0 && switchRect.right <= save.left && save.right <= innerWidth && close.right <= innerWidth;
    })()`);
    if (!fits) throw new Error(`Title controls overlap at ${width}px: ` + JSON.stringify(await evaluate(`Array.from(document.querySelectorAll('.title-bar, .title-left, .title-center, .title-right, .window-btn')).map(el => ({class: el.className, rect: el.getBoundingClientRect().toJSON(), grid: getComputedStyle(el).gridTemplateColumns, minWidth: getComputedStyle(el).minWidth}))`)));
    const screenshot = await send('Page.captureScreenshot', { format: 'png' }, sessionId);
    writeFileSync(join(output, `title-${width}.png`), Buffer.from(screenshot.data, 'base64'));
  }
  if (exceptions.length || missing.length) throw new Error(JSON.stringify({ exceptions, missing }));
  console.log(JSON.stringify({ ok: true, checks: ['failed initial save leaves AutoSave off', 'open Markdown and package tabs', 'switch preserves drafts and history', 'window close checks background tabs', 'failed save and cancel preserve tabs', 'discard closes one tab', 'responsive title bar'], output }));
  }
} finally {
  browser.kill();
  server.close();
}
