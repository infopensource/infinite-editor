import { build } from 'esbuild';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, extname, sep } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

if (process.argv[2] === 'page-furniture-entry') {
  await import('./test-page-furniture-entry-browser.mjs');
  process.exit(process.exitCode ?? 0);
}

if (process.argv[2] === 'file-actions') {
  await import('./test-file-actions-browser.mjs');
  process.exit(process.exitCode ?? 0);
}

if (process.argv[2] === 'dialog') {
  await import('./test-loading-dialog-browser.mjs');
  process.exit(process.exitCode ?? 0);
}

const root = fileURLToPath(new URL('../', import.meta.url));
const output = mkdtempSync(join(tmpdir(), 'infinite-pagination-'));
const scenarios = process.argv.length > 2 ? process.argv.slice(2) : ['nested', 'table', 'table-long-cell', 'table-long-header', 'mixed', 'math-input', 'page-furniture'];
const fixtures = {
  focus: 'focus_browser.js',
  'scroll-progress': 'scroll_progress_browser.js',
  notes: 'notes_browser.js',
  'list-editing': 'list_editing_browser.js',
  links: 'links_browser.js',
  alignment: 'alignment_browser.js',
  zoom: 'zoom_browser.js',
  'tables-rendering': 'tables_browser.js',
  lists: 'lists_browser.js',
  selection: 'selection_browser.js',
  performance: 'performance_browser.js',
};
const fixture = Object.entries(fixtures).find(([scenario]) => scenarios.includes(scenario))?.[1]
  ?? 'pagination_browser.js';
const bundle = await build({
  entryPoints: [resolve(root, 'web/tests/browser', fixture)],
  loader: { '.md': 'text', '.png': 'dataurl' }, bundle: true, write: false, format: 'iife',
});
const wordStyleFiles = [...readFileSync(resolve(root, 'src/styling.rs'), 'utf8')
  .matchAll(/include_str!\("\.\.\/assets\/styling\/word\/([^"/]+\.css)"\)/g)]
  .map(([, file]) => file);
if (wordStyleFiles.length === 0) throw new Error('No word styles found in src/styling.rs');
const zoomCss = scenarios.includes('focus') || scenarios.includes('scroll-progress') || scenarios.includes('notes') || scenarios.includes('links') || scenarios.includes('zoom') || scenarios.includes('tables-rendering') || scenarios.includes('lists') || scenarios.includes('selection') || scenarios.includes('page-furniture')
  ? wordStyleFiles.map(file => readFileSync(resolve(root, 'assets/styling/word', file), 'utf8')).join('')
  : '';
const css = readFileSync(resolve(root, 'assets/styling/wysiwyg_core.css'), 'utf8')
  + (scenarios.includes('links') ? readFileSync(resolve(root, 'assets/styling/theme.css'), 'utf8') : '')
  + readFileSync(resolve(root, 'assets/math.bundle.css'), 'utf8');
const math = readFileSync(resolve(root, 'assets/math.bundle.js'), 'utf8');
const html = `<!doctype html><meta charset="utf-8"><style>
* { box-sizing: border-box; } body { margin: 0; background: #eef2f7; }
.document-page { width: var(--page-width); min-height: var(--page-height); padding: var(--page-padding-top) var(--page-padding-right) var(--page-padding-bottom) var(--page-padding-left); margin: 20px auto; border: 1px solid #d1d5db; background: white; }
${zoomCss}
${css}</style>${scenarios.includes('selection') ? '<div class="word-shell" style="grid-template-rows:minmax(0,1fr)"><main class="editor-surface">' : ''}<div class="infinite-pm-surface paged"><article class="document-page infinite-pm-page" style="--page-width:210mm;--page-height:120mm;--page-padding-top:15mm;--page-padding-bottom:15mm;--page-padding-left:22mm;--page-padding-right:22mm"><div id="host" class="infinite-pm-host"></div></article></div>${scenarios.includes('selection') ? '</main></div>' : ''}<pre id="result"></pre><script>${math}</script><script>${bundle.outputFiles[0].text}</script>`;
const path = join(output, 'test.html');
writeFileSync(path, html);
if (process.argv.includes('--build-only')) {
  console.log(path);
  process.exit(0);
}

// Real time and native animation frames. CDP pipes avoid a network listener,
// virtual-clock distortions and timing-dependent --dump-dom snapshots.
const browser = spawn(process.env.CHROMIUM || 'chromium', [
  '--headless', '--no-sandbox', '--disable-gpu', '--disable-background-networking',
  '--no-first-run', '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
  '--remote-debugging-pipe', `--user-data-dir=${join(output, 'profile')}`,
], { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] });
const pending = new Map();
let sequence = 0;
let buffer = '';
let errors = '';
browser.stderr.on('data', chunk => { errors = (errors + chunk).slice(-4000); });
function rejectPending(error) {
  for (const entry of pending.values()) { clearTimeout(entry.timer); entry.reject(error); }
  pending.clear();
}
browser.on('error', rejectPending);
browser.on('exit', () => rejectPending(new Error(errors || 'Browser exited')));
browser.stdio[3].on('error', rejectPending);
browser.stdio[4].on('error', rejectPending);
browser.stdio[4].on('data', chunk => {
  buffer += chunk;
  let end;
  while ((end = buffer.indexOf('\0')) !== -1) {
    const message = JSON.parse(buffer.slice(0, end));
    buffer = buffer.slice(end + 1);
    const entry = pending.get(message.id);
    if (entry) {
      pending.delete(message.id);
      clearTimeout(entry.timer);
      if (message.error) entry.reject(new Error(message.error.message));
      else entry.resolve(message.result);
    }
  }
});
function send(method, params = {}, sessionId) {
  return new Promise((resolve, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`Timed out: ${method}`)); }, 30000);
    pending.set(id, { resolve, reject, timer });
    browser.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + '\0');
  });
}
let templateServer;
try {
  if (scenarios.includes('page-furniture')) {
    // Read the actual Dioxus-rendered markup, never a duplicated HTML fixture.
    // Build with: dx build --web --example page_furniture_harness --no-default-features --features web --offline
    const fixtureRoot = resolve(root, 'target/dx/page_furniture_harness/debug/web/public');
    readFileSync(join(fixtureRoot, 'index.html'));
    templateServer = createServer((request, response) => {
      const requested = resolve(fixtureRoot, '.' + new URL(request.url, 'http://localhost').pathname);
      if (requested !== fixtureRoot && !requested.startsWith(fixtureRoot + sep)) { response.writeHead(403).end(); return; }
      try {
        const file = requested === fixtureRoot ? join(fixtureRoot, 'index.html') : requested;
        const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm' };
        const content = readFileSync(file);
        response.writeHead(200, { 'Content-Type': mime[extname(file)] ?? 'application/octet-stream' });
        response.end(content);
      } catch { response.writeHead(404).end(); }
    });
    await new Promise((resolve, reject) => {
      templateServer.once('error', reject);
      templateServer.listen(0, '127.0.0.1', resolve);
    });
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    await send('Page.enable', {}, sessionId);
    await send('Page.navigate', { url: `http://127.0.0.1:${templateServer.address().port}/` }, sessionId);
    let template;
    for (let attempt = 0; attempt < 120 && !template; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 50));
      const result = await send('Runtime.evaluate', {
        expression: "document.querySelector('#page-furniture-dialog-template')?.outerHTML", returnByValue: true,
      }, sessionId);
      template = result.result?.value;
    }
    if (!template) throw new Error('Dioxus page furniture template did not mount');
    writeFileSync(path, html.replace('<pre id="result">', () => template + '<pre id="result">'));
    await send('Target.closeTarget', { targetId });
  }
  for (const scenario of scenarios) {
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    await send('Page.enable', {}, sessionId);
    await send('Runtime.enable', {}, sessionId);
    await send('Emulation.setDeviceMetricsOverride', { width: 1000, height: 1000, deviceScaleFactor: 1, mobile: false }, sessionId);
    await send('Page.bringToFront', {}, sessionId);
    await send('Page.navigate', { url: `${pathToFileURL(path)}?case=${scenario}` }, sessionId);
    let report;
    const deadline = Date.now() + 25000;
    while (!report && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 100));
      const evaluated = await send('Runtime.evaluate', {
        expression: 'document.getElementById("result")?.textContent || ""', returnByValue: true,
      }, sessionId);
      if (evaluated.result?.value) report = JSON.parse(evaluated.result.value);
    }
    if (!report) throw new Error(`No result from ${scenario}`);
    if (scenario === 'focus' && report.ok) {
      const evaluate = async expression => {
        const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId);
        if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? 'Focus evaluation failed');
        return result.result.value;
      };
      const before = await evaluate('window.focusSnapshot()');
      let clicks = 0;
      for (const zoom of [0.5, 1, 1.5, 2]) {
        await evaluate(`document.querySelector('.editor-surface').style.setProperty('--editor-zoom', ${zoom}); window.dispatchEvent(new Event('infinite-editor-zoom'))`);
        for (const [fn, count, inNote] of [['focusPoint', 9, false], ['focusNotePoint', 20, true]]) {
          for (let index = 0; index < count; index++) {
            const point = await evaluate(`window.${fn}(${index})`);
            if (point.blocked) throw new Error(`Hit target blocked at zoom ${zoom}: ${JSON.stringify(point)}`);
            for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', {
              type, x: point.x, y: point.y, button: 'left', clickCount: 1,
            }, sessionId);
            await new Promise(resolve => setTimeout(resolve, 40));
            const snapshot = await evaluate('window.focusSnapshot()');
            if (!snapshot.focused || Math.abs(snapshot.selection - point.expected) > 1 || snapshot.inNote !== inNote) {
              throw new Error(`Native click selected wrong text at zoom ${zoom}: ${JSON.stringify({ point, snapshot: { ...snapshot, markdown: undefined } })}`);
            }
            clicks++;
          }
        }
      }
      const after = await evaluate('window.focusSnapshot()');
      if (before.metrics.started !== after.metrics.started || before.metrics.committed !== after.metrics.committed) throw new Error('Clicking/scaling/scrolling restarted pagination');
      if (before.markdown !== after.markdown) throw new Error('Clicking changed document content');
      await evaluate(`document.querySelector('.editor-surface').style.setProperty('--editor-zoom', 1)`);
      for (const [fn, marker] of [['focusPoint', 'BODY_EDIT'], ['focusNotePoint', 'NOTE_EDIT']]) {
        const point = await evaluate(`window.${fn}(0)`);
        for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', {
          type, x: point.x, y: point.y, button: 'left', clickCount: 1,
        }, sessionId);
        await new Promise(resolve => setTimeout(resolve, 40));
        await evaluate(`void (window.focusBeforeEdit = window.focusSession.editor.state.doc)`);
        await send('Input.insertText', { text: marker }, sessionId);
        const edit = await evaluate(`(() => {
          const session = window.focusSession;
          session.flushChange();
          const note = session.editor.view.dom.querySelector('[data-footnote-definition="f2"]').textContent;
          const correctTarget = ${fn === 'focusNotePoint'} === note.includes('${marker}');
          const synchronized = window.InfiniteMarkdownEditor.getValue().includes('${marker}');
          session.command('undo');
          return { correctTarget, synchronized, restored: session.editor.state.doc.eq(window.focusBeforeEdit) };
        })()`);
        if (!edit.correctTarget || !edit.synchronized || !edit.restored) throw new Error(`Native editing/undo failed: ${JSON.stringify({ fn, edit })}`);
        await evaluate(`new Promise((resolve, reject) => {
          const deadline = performance.now() + 10000;
          const poll = () => {
            if (document.querySelector('.infinite-pm-page').dataset.paginationState === 'idle') resolve();
            else if (performance.now() > deadline) reject(new Error('Edit pagination did not settle'));
            else setTimeout(poll, 40);
          }; setTimeout(poll, 100);
        })`);
      }
      console.log('Native focus checks', { clicks, paginationJobs: after.metrics.started });
    }
    if (scenario === 'list-editing' && report.ok) {
      await new Promise(resolve => setTimeout(resolve, 300));
      for (const [key, windowsVirtualKeyCode, expected] of [['Backspace', 8, '一新字四五六'], ['Delete', 46, '一二三新字六']]) {
        await send('Runtime.evaluate', { expression: 'window.prepareNativeDeletion()' }, sessionId);
        const press = (type, autoRepeat = false) => send('Input.dispatchKeyEvent',
          { type, key, code: key, windowsVirtualKeyCode, autoRepeat }, sessionId);
        await press('keyDown');
        // A key repeat queued during a long layout must not be replayed.
        await send('Input.dispatchKeyEvent', {
          type: 'keyDown', key, code: key, windowsVirtualKeyCode, autoRepeat: true, timestamp: Date.now() / 1000 - 0.2,
        }, sessionId);
        await press('keyDown', true);
        await press('keyUp');
        await press('keyDown', true);
        await send('Input.insertText', { text: '新字' }, sessionId);
        await press('keyDown', true);
        await press('keyUp');
        const actual = await send('Runtime.evaluate', {
          expression: '({ text: window.listEditingBrowserEditor.state.doc.textContent, leaked: window.leakedEdits })',
          returnByValue: true,
        }, sessionId);
        if (actual.result.value.text !== expected || actual.result.value.leaked.length) {
          throw new Error(`Native ${key} repeat regression: ${JSON.stringify(actual.result.value)}`);
        }
      }
      await send('Runtime.evaluate', { expression: 'window.prepareNativeListEditing()' }, sessionId);
      for (const [key, modifiers, expected] of [
        ['Tab', 0, '* 父\n  * 子'],
        ['Tab', 8, '* 父\n* 子'],
        ['Backspace', 0, '* 父\n\n  子'],
        ['Backspace', 0, '* 父子'],
        ['Tab', 0, '* 父子<!-- infinite-editor:list-indent=1 -->'],
        ['Tab', 8, '* 父子'],
      ]) {
        const keyCode = key === 'Tab' ? 9 : 8;
        await send('Input.dispatchKeyEvent', { type: 'keyDown', key, code: key, windowsVirtualKeyCode: keyCode, modifiers }, sessionId);
        await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode: keyCode, modifiers }, sessionId);
        const actual = await send('Runtime.evaluate', {
          expression: `({ markdown: window.listEditingBrowserEditor.getMarkdown(), focused: window.listEditingBrowserEditor.view.hasFocus() })`, returnByValue: true,
        }, sessionId);
        if (actual.result.value?.markdown !== '正文\n\n' + expected || !actual.result.value?.focused) {
          throw new Error(`Native ${modifiers ? 'Shift-' : ''}${key} failed: ${JSON.stringify(actual.result.value)}`);
        }
      }
      await send('Runtime.evaluate', { expression: 'window.prepareNativeListBody()' }, sessionId);
      for (const [key, keyCode, expected] of [['Enter', 13, '* 标题\n* &nbsp;\n* 后项'], ['Backspace', 8, '* 标题\n\n  &nbsp;\n* 后项']]) {
        await send('Input.dispatchKeyEvent', { type: 'keyDown', key, code: key, windowsVirtualKeyCode: keyCode }, sessionId);
        await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode: keyCode }, sessionId);
        const actual = await send('Runtime.evaluate', { expression: 'window.listEditingBrowserEditor.getMarkdown()', returnByValue: true }, sessionId);
        if (actual.result.value !== expected) throw new Error(`Native Enter failed to start list body: ${JSON.stringify(actual.result.value)}`);
      }
      await send('Input.insertText', { text: '正文' }, sessionId);
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }, sessionId);
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }, sessionId);
      await send('Input.insertText', { text: '第二段' }, sessionId);
      const body = await send('Runtime.evaluate', { expression: 'window.listEditingBrowserEditor.getMarkdown()', returnByValue: true }, sessionId);
      if (body.result.value !== '* 标题\n\n  正文\n\n  第二段\n* 后项') throw new Error(`Native Enter split the list body incorrectly: ${JSON.stringify(body.result.value)}`);
      for (const [key, keyCode] of [['Enter', 13], ['Backspace', 8]]) {
        await send('Runtime.evaluate', { expression: 'window.prepareNativeBlankAfterSublist()' }, sessionId);
        const initial = await send('Runtime.evaluate', { expression: 'window.nativeListEditingSnapshot()', returnByValue: true }, sessionId);
        for (const depth of [2, 1, 0]) {
          await send('Input.dispatchKeyEvent', { type: 'keyDown', key, code: key, windowsVirtualKeyCode: keyCode }, sessionId);
          await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode: keyCode }, sessionId);
          const current = await send('Runtime.evaluate', { expression: 'window.nativeListEditingSnapshot()', returnByValue: true }, sessionId);
          const snapshot = current.result.value;
          if (JSON.stringify(snapshot?.following) !== JSON.stringify(initial.result.value?.following)) {
            throw new Error(`Native ${key} changed subsequent list depths, attributes, markers or horizontal positions: ${JSON.stringify(snapshot)}`);
          }
          if (snapshot?.depth !== depth || snapshot?.text !== '' || !snapshot?.focused || !snapshot?.roundtrip || !snapshot?.hiddenHeadings || snapshot?.content !== initial.result.value?.content
            || (key === 'Enter' && depth > 0 && (!snapshot.marker || snapshot.listType !== (depth === 2 ? 'bullet_list' : 'ordered_list')))) {
            throw new Error(`Native ${key} did not exit exactly one level while preserving the blank: ${JSON.stringify(snapshot)}`);
          }
        }
        if (key === 'Backspace') {
          await send('Input.dispatchKeyEvent', { type: 'keyDown', key, code: key, windowsVirtualKeyCode: keyCode }, sessionId);
          await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode: keyCode }, sessionId);
          const current = await send('Runtime.evaluate', { expression: 'window.nativeListEditingSnapshot()', returnByValue: true }, sessionId);
          if (current.result.value?.text !== 'No idea in Westlaw' || current.result.value?.offset !== 18 || !current.result.value?.roundtrip) {
            throw new Error(`Native Backspace did not delete the paragraph boundary after exiting all levels: ${JSON.stringify(current.result.value)}`);
          }
          if (JSON.stringify(current.result.value?.following) !== JSON.stringify(initial.result.value?.following)) {
            throw new Error(`Native Backspace moved subsequent lists when removing the blank paragraph: ${JSON.stringify(current.result.value)}`);
          }
        }
      }
      report.nativeKeyboard = true;
    }
    if (scenario === 'links' && report.ok) {
      const anchor = await send('Runtime.evaluate', { expression: 'window.linkBrowserAnchor', returnByValue: true }, sessionId);
      let { x, y } = anchor.result.value;
      await send('Emulation.setDeviceMetricsOverride', { width: 1000, height: 700, deviceScaleFactor: 1, mobile: false }, sessionId);
      const settled = await send('Runtime.evaluate', { expression: `(async () => {
        await new Promise(resolve => setTimeout(resolve, 150));
        const box = window.linkBrowserSession.editor.view.dom.querySelector('a').getBoundingClientRect();
        return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
      })()`, awaitPromise: true, returnByValue: true }, sessionId);
      ({ x, y } = settled.result.value);
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 }, sessionId);
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 }, sessionId);
      const ordinary = await send('Runtime.evaluate', { expression: `(() => {
        return window.linkBrowserOpened.length === 0 && !document.querySelector('.infinite-link-dialog');
      })()`, returnByValue: true }, sessionId);
      if (!ordinary.result.value) throw new Error('An ordinary link click navigated or opened the editor');
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1, button: 'none' }, sessionId);
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' }, sessionId);
      const tooltip = await send('Runtime.evaluate', { expression: `(async () => {
        await new Promise(resolve => setTimeout(resolve, 350));
        const tip = document.querySelector('.infinite-link-tooltip');
        if (!tip) return false;
        const bounds = tip.getBoundingClientRect();
        const ok = tip.textContent.includes('https://example.com/guide') && tip.textContent.includes('Ctrl')
          && bounds.left >= 0 && bounds.right <= innerWidth && bounds.top >= 0 && bounds.bottom <= innerHeight;
        return { ok, text: tip.textContent, bounds: bounds.toJSON() };
      })()`, awaitPromise: true, returnByValue: true }, sessionId);
      if (!tooltip.result.value?.ok) throw new Error('Link hover did not show its address and Ctrl-click hint within the viewport: ' + JSON.stringify(tooltip.result.value));
      const hoverShot = await send('Page.captureScreenshot', { format: 'png' }, sessionId);
      writeFileSync(join(output, 'links-hover.png'), Buffer.from(hoverShot.data, 'base64'));
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Control', code: 'ControlLeft', windowsVirtualKeyCode: 17, modifiers: 2 }, sessionId);
      const pointer = await send('Runtime.evaluate', { expression: 'getComputedStyle(window.linkBrowserSession.editor.view.dom.querySelector("a")).cursor === "pointer"', returnByValue: true }, sessionId);
      if (!pointer.result.value) throw new Error('Holding Ctrl did not change the link cursor');
      await send('Runtime.evaluate', { expression: `window.linkNavigationBaseline = { markdown: window.linkBrowserSession.editor.getMarkdown(), selection: JSON.stringify(window.linkBrowserSession.editor.state.selection.toJSON()) }`, returnByValue: true }, sessionId);
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1, modifiers: 2 }, sessionId);
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1, modifiers: 2 }, sessionId);
      const followed = await send('Runtime.evaluate', { expression: `(() => {
        const opened = window.linkBrowserOpened;
        const editor = window.linkBrowserSession.editor;
        const selection = JSON.stringify(editor.state.selection.toJSON());
        const markdown = editor.getMarkdown();
        const ok = opened.length === 1 && opened[0][0] === 'https://example.com/guide'
          && opened[0][1] === '_blank' && opened[0][2] === 'noopener,noreferrer'
          && markdown === window.linkNavigationBaseline.markdown
          && selection === window.linkNavigationBaseline.selection;
        return { ok, opened, selection, markdown, baseline: window.linkNavigationBaseline };
      })()`, returnByValue: true }, sessionId);
      if (!followed.result.value?.ok) throw new Error('Ctrl-click did not open exactly once while preserving the document and selection: ' + JSON.stringify(followed.result.value));
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Control', code: 'ControlLeft', windowsVirtualKeyCode: 17 }, sessionId);
      report.ctrlClick = true;
      report.addressTooltip = true;
      // Separate the next normal double click from the earlier mouse sequence.
      await send('Runtime.evaluate', { expression: 'new Promise(resolve => setTimeout(resolve, 550))', awaitPromise: true }, sessionId);
      for (const clickCount of [1, 2]) {
        await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount }, sessionId);
        await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount }, sessionId);
      }
      const opened = await send('Runtime.evaluate', {
        expression: 'document.getElementById("infinite-link-href")?.value === "https://example.com/guide" && document.activeElement.id === "infinite-link-href"', returnByValue: true,
      }, sessionId);
      if (!opened.result.value) throw new Error('Double click did not open a focused editor for the existing link');
      for (const [width, height, theme] of [[1000, 700, 'light'], [375, 600, 'light'], [680, 480, 'dark']]) {
        await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false }, sessionId);
        const visible = await send('Runtime.evaluate', { expression: `(() => {
          document.querySelector('.word-shell').className = 'word-shell theme-${theme} theme-office';
          const buttons = [...document.querySelectorAll('.infinite-link-footer button')];
          return buttons.every(button => { const box = button.getBoundingClientRect(); return box.top >= 0 && box.bottom <= innerHeight && box.left >= 0 && box.right <= innerWidth; });
        })()`, returnByValue: true }, sessionId);
        if (!visible.result.value) throw new Error(`Link actions clipped at ${width}x${height}`);
        const shot = await send('Page.captureScreenshot', { format: 'png' }, sessionId);
        writeFileSync(join(output, `links-${theme}-${width}x${height}.png`), Buffer.from(shot.data, 'base64'));
      }
    }
    const screenshot = await send('Page.captureScreenshot', { format: 'png' }, sessionId);
    const imagePath = join(output, scenario + '.png');
    writeFileSync(imagePath, Buffer.from(screenshot.data, 'base64'));
    writeFileSync(join(output, scenario + '.json'), JSON.stringify(report, null, 2));
    console.log(scenario, report, imagePath);
    if (!report.ok) process.exitCode = 1;
    if (scenario === 'page-furniture' && report.ok) {
      const retainedChrome = await send('Runtime.evaluate', {
        expression: `(async () => {
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const selectors = ['.infinite-pm-pagination-layer', '.infinite-pm-furniture-layer'];
          const layers = selectors.map(selector => document.querySelector(selector));
          const before = layers.map(layer => [...layer.children]);
          if (before.some(nodes => nodes.length === 0)) return false;
          window.dispatchEvent(new Event('scroll'));
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          return layers.every((layer, index) => layer.children.length === before[index].length
            && [...layer.children].every((node, i) => node === before[index][i]));
        })()`, awaitPromise: true, returnByValue: true,
      }, sessionId);
      if (!retainedChrome.result.value) throw new Error('Unchanged scroll rebuilt page chrome or furniture');

      const sourceZoom = await send('Runtime.evaluate', { expression: `(() => {
        const shell = document.createElement('div');
        shell.className = 'word-shell';
        shell.style.cssText = 'position:fixed;left:0;top:0;width:800px;height:500px;display:block;--editor-zoom:2';
        const source = document.createElement('main'); source.className = 'editor-surface markdown-mode';
        source.style.cssText = 'width:100%;height:100%';
        source.innerHTML = '<div class="markdown-code-editor">Source</div><div class="markdown-preview-pane">Preview</div>';
        shell.appendChild(source); document.body.appendChild(shell);
        const before = source.getBoundingClientRect().width;
        const unscaled = getComputedStyle(source).transform === 'none';
        source.classList.remove('markdown-mode');
        const richScaled = getComputedStyle(source).transform !== 'none';
        source.classList.add('markdown-mode');
        const restored = source.getBoundingClientRect().width === before;
        shell.remove(); return unscaled && richScaled && restored;
      })()`, returnByValue: true }, sessionId);
      if (!sourceZoom.result.value) throw new Error('Document zoom leaked into Markdown mode');

      for (const [width, height] of [[1000, 600], [680, 480], [1280, 720]]) {
        await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false }, sessionId);
        await new Promise(resolve => setTimeout(resolve, 180));
        const visibility = await send('Runtime.evaluate', { expression: `(() => {
          const dialog = document.getElementById('page-furniture-dialog');
          const buttons = [...dialog.querySelectorAll('.page-furniture-buttons button')];
          return buttons.every(button => {
            const box = button.getBoundingClientRect();
            return box.top >= 0 && box.bottom <= innerHeight && box.left >= 0 && box.right <= innerWidth
              && document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2) === button;
          }) && dialog.scrollHeight <= dialog.clientHeight + 1;
        })()`, returnByValue: true }, sessionId);
        if (!visibility.result.value) throw new Error(`Settings actions clipped at ${width}x${height}`);
        const shot = await send('Page.captureScreenshot', { format: 'png' }, sessionId);
        writeFileSync(join(output, `page-furniture-${width}x${height}.png`), Buffer.from(shot.data, 'base64'));
      }

      await send('Runtime.evaluate', { expression: `
        document.body.innerHTML = window.furniturePrintHtml;
        const style = document.createElement('style');
        style.textContent = '@page { size: 210mm 120mm; margin: 0; } html,body {margin:0;padding:0;} .document-flow {display:block;padding:0;} .document-page {margin:0;box-shadow:none;break-after:page;} .document-page:last-child {break-after:auto;}';
        document.head.appendChild(style);
      ` }, sessionId);
      const pdf = await send('Page.printToPDF', { preferCSSPageSize: true, printBackground: true }, sessionId);
      writeFileSync(join(output, 'page-furniture.pdf'), Buffer.from(pdf.data, 'base64'));
    }
    await send('Target.closeTarget', { targetId });
  }
} finally {
  templateServer?.close();
  for (const entry of pending.values()) clearTimeout(entry.timer);
  browser.kill();
}
