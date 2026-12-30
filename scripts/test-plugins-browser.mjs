import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { readFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { resolve, join, extname, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { manifestFromPackage } from '../packages/plugin-sdk/manifest.js';

const root = resolve('target/dx/infinite-editor/debug/web/public');
const missing = [];
const output = mkdtempSync(join(tmpdir(), 'infinite-file-actions-'));
const server = createServer(async (request, response) => {
  const path = resolve(root, '.' + new URL(request.url, 'http://localhost').pathname);
  if (path !== root && !path.startsWith(root + sep)) { response.writeHead(403).end(); return; }
  try {
    const file = path === root ? join(root, 'index.html') : path;
    const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm' };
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
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`Timed out: ${method}`)); }, 30000);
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
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `
    localStorage.setItem('infinite-editor.theme', JSON.stringify({mode:'dark',preset:'plum',custom_color:'#70548d'}));

  ` }, sessionId);
  await send('Emulation.setDeviceMetricsOverride', { width: 1000, height: 800, deviceScaleFactor: 1, mobile: false }, sessionId);
  const evaluate = async expression => {
    let result;
    try { result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId); } catch (error) { throw new Error(error.message + ': ' + expression.slice(0, 600)); }
    if (result.exceptionDetails) {
      const debug = await send('Runtime.evaluate', {expression: `({settings:document.querySelector('.plugin-settings')?.innerText, scripts:[...document.scripts].map(s=>s.src)})`,returnByValue:true},sessionId);
      throw new Error((result.exceptionDetails.exception?.description ?? 'Evaluation failed')+' in '+expression.slice(0,200)+' '+JSON.stringify(debug.result.value));
    }
    return result.result.value;
  };
  const until = async (expression, message) => {
    for (let i = 0; i < 120; i++) { if (await evaluate(expression)) return; await pause(50); }
    throw new Error(message + ': ' + exceptions.join('\n') + JSON.stringify({missing, dom: await evaluate(`({commandResults:window.pluginHistoryResults,body: document.body.innerText.slice(-1800), markdown: window.InfiniteMarkdownEditor?.getValue(), revision: window.InfiniteMarkdownEditor?.getRevision(), richText: document.querySelector('.ProseMirror')?.textContent, history: window.InfiniteMarkdownEditor?.historyStatus(), trap: typeof window.createFocusTrap, scripts: [...document.scripts].map(s=>s.src)})`)}));
  };

  await send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/` }, sessionId);
  await until(`!!document.querySelector('.ProseMirror') && !!window.InfiniteMarkdownEditor?.getSnapshot() && !document.querySelector('[data-slot="dialog-content"]')`, 'Editor did not initialize');
  const checks = [];
  const click = text => evaluate(`[...document.querySelectorAll('#plugin-panel button')].find(button => button.textContent === ${JSON.stringify(text)}).click()`);
  const set = (selector, value, eventName = 'input') => evaluate(`(() => { const input = document.querySelector(${JSON.stringify(selector)}); if (!input) throw new Error('Missing control'); input.value = ${JSON.stringify(value)}; input.dispatchEvent(new Event(${JSON.stringify(eventName)}, { bubbles: true })); })()`);
  const chooseScope = async value => {
    await evaluate(`document.querySelector('.plugin-scope-menu > summary').click()`);
    await evaluate(`document.querySelector('.plugin-scope-menu button[data-value="${value}"]').click()`);
    await until(`document.getElementById('plugin-panel').dataset.runtime === 'active' && document.querySelector('.plugin-scope-menu button[aria-pressed="true"]')?.dataset.value === ${JSON.stringify(value)}`, 'Scope did not apply');
  };
  const cardClick = async (id, title) => {
    if (!await evaluate(`[...document.querySelectorAll('.plugin-card[data-plugin="${id}"] button')].some(button => button.textContent === ${JSON.stringify(title)})`)) await evaluate(`document.querySelector('.plugin-card[data-plugin="${id}"] button[aria-expanded]').click()`);
    await evaluate(`[...document.querySelectorAll('.plugin-card[data-plugin="${id}"] button')].find(button => button.textContent === ${JSON.stringify(title)}).click()`);
  };
  const enable = async (id, grants) => {
    await cardClick(id, '启用');
    if (!await evaluate(`!!document.querySelector('.plugin-card[data-plugin="${id}"] input[type="checkbox"]')`)) await evaluate(`document.querySelector('.plugin-card[data-plugin="${id}"] button[aria-expanded]').click()`);
    for (let index = 0; index < grants; index++) await evaluate(`(() => { const input = document.querySelectorAll('.plugin-card[data-plugin="${id}"] input[type="checkbox"]')[${index}]; if (!input.checked) input.click(); })()`);
  };
  await until(`document.getElementById('plugin-panel')?.dataset.mounted === 'true'`, 'Plugin host not mounted');
  await evaluate(`document.getElementById('open-plugins').click()`);
  await until(`document.querySelectorAll('.plugin-card').length === 3`, 'Default catalog not installed');
  await until(`document.querySelector('.file-sidebar').dataset.panel === 'extensions' && !document.getElementById('plugin-panel').hidden`, 'Extensions did not open in shared sidebar');
  if (!await evaluate(`!!document.querySelector('.file-sidebar > #plugin-panel') && !document.querySelector('.tabs-row #open-plugins') && !document.querySelector('.tabs-row #plugin-contributions') && document.querySelector('#plugin-contributions').children.length === 0 && !document.querySelector('#workspace-sidebar-panel')`)) throw new Error('Extensions are not isolated in the shared left sidebar');
  await set('.plugin-manager-search input', 'infinite.ai');
  if (!await evaluate(`document.querySelectorAll('.plugin-card').length === 1 && !!document.querySelector('.plugin-card[data-plugin="infinite.ai"]')`)) throw new Error('Installed plugin search failed');
  await set('.plugin-manager-search input', '');
  const managerShot = await send('Page.captureScreenshot', { format: 'png' }, sessionId);
  writeFileSync(join(output, 'sidebar-extensions.png'), Buffer.from(managerShot.data, 'base64'));
  if (!await evaluate(`[...document.querySelectorAll('.plugin-card input[type="checkbox"]')].every(input => !input.checked)`)) throw new Error('Default grants should be empty');
  await enable('infinite.ai', 3);
  if (!await evaluate(`[...document.querySelectorAll('.plugin-card[data-plugin="infinite.ai"] input[type="checkbox"]')].every(input=>input.checked)`)) throw new Error('Enable did not grant required capabilities');
  await cardClick('example.document-tools', '卸载');
  const { root: documentRoot } = await send('DOM.getDocument', {}, sessionId);
  const { nodeId: uploadId } = await send('DOM.querySelector', { nodeId: documentRoot.nodeId, selector: '#plugin-panel input[type="file"]' }, sessionId);
  await send('DOM.setFileInputFiles', { nodeId: uploadId, files: [resolve('assets/plugins/example.document-tools.infplugin.json')] }, sessionId);
  await until(`document.querySelectorAll('.plugin-card').length === 3`, 'Standalone plugin artifact not installed');
  await enable('example.document-tools', 2);
  if (!await evaluate(`document.querySelectorAll('#plugin-contributions .plugin-activity').length === 2`)) throw new Error('Enabled plugin activities did not appear');
  checks.push('shared left sidebar: fixed manager, separate enabled plugin icons, installed search, no ribbon entries');
  checks.push('standalone package install, enable and capability grants');
  await evaluate(`document.querySelector('#plugin-contributions [data-plugin="infinite.ai"]').click()`);
  await until(`!!document.querySelector('[data-field="prompt"]')`, 'AI extension did not activate');
  await until(`document.querySelector('.file-sidebar').dataset.panel === 'plugin' && !document.getElementById('plugin-panel').hidden`, 'Plugin view did not replace manager');
  if (!await evaluate(`document.querySelector('.plugin-settings').hidden && !!document.querySelector('.plugin-node-composer')`)) throw new Error('Settings cover the conversation');
  const width = await evaluate(`document.getElementById('plugin-panel').getBoundingClientRect().width`);
  await evaluate(`document.querySelector('#workspace-sidebar-resize').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true,cancelable:true}))`);
  if (!await evaluate(`Math.abs(document.getElementById('plugin-panel').getBoundingClientRect().width - ${width + 20}) < 2`)) throw new Error('Sidebar resize is not accessible');
  await evaluate(`document.querySelector('#workspace-sidebar-resize').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowLeft',bubbles:true,cancelable:true}))`);
  await evaluate(`document.querySelector('button[aria-label="连接与插件设置"]').click()`);
  await set('#plugin-panel [data-setting="model"]', 'gpt-6.1-sol');
  await evaluate(`(() => { const data = new DataTransfer(); data.setData('text', JSON.stringify({_type:'newapi_channel_conn',url:'https://provider.example',key:'browser-test-secret'})); document.querySelector('#plugin-panel input[type="password"]').dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true})); })()`);
  if (!await evaluate(`document.querySelector('[data-connection="provider"]').value === 'https://provider.example/v1'`)) throw new Error('Connection JSON was not imported');
  if (!await evaluate(`document.getElementById('plugin-panel').dataset.runtime === 'active' && !document.querySelector('.plugin-settings').textContent.includes('重新激活')`)) throw new Error('Typing settings interrupted the plugin or requires reactivation');
  await evaluate(`window.InfinitePluginNative = async request => ({data:[{id:'gpt-6.1-sol'},...Array.from({length:125},(_,i)=>({id:'api-model-'+i}))]})`);
  await evaluate(`document.querySelector('.plugin-settings-tabs button[data-group="models"]').click()`);
  await click('获取全部模型');
  await until(`document.querySelector('.plugin-model-list')?.options.length === 126`, 'API model list was truncated');
  await set('.plugin-settings input[type="search"]', 'api-model-124');
  if (!await evaluate(`document.querySelector('.plugin-model-list').options.length===1`)) throw new Error('Model search failed');
  await evaluate(`document.querySelector('.plugin-model-list').value='api-model-124'; document.querySelector('.plugin-model-list').dispatchEvent(new Event('change',{bubbles:true}))`);
  if (!await evaluate(`document.querySelector('[data-setting="model"]').value==='api-model-124'`)) throw new Error('Model selection failed');
  await set('.plugin-settings input[type="search"]', '');
  await set('#plugin-panel [data-setting="model"]', 'gpt-6.1-sol');
  const settingsShot = await send('Page.captureScreenshot', { format: 'png' }, sessionId);
  writeFileSync(join(output, 'agent-settings.png'), Buffer.from(settingsShot.data, 'base64'));
  checks.push('unsaved connection discovers all 126 API models; search and selection work');
  await click('保存并应用');
  await until(`!!document.querySelector('[data-field="prompt"]') && document.getElementById('plugin-panel').dataset.runtime === 'active' && document.querySelector('input[type="password"]')?.placeholder.includes('已保存') && document.querySelector('.plugin-settings').hidden`, 'AI settings did not finish saving');
  await send('Page.reload', {}, sessionId);
  await until(`document.getElementById('plugin-panel')?.dataset.mounted==='true' && !!document.querySelector('#plugin-contributions [data-plugin="infinite.ai"]')`, 'Enabled package did not survive reload');
  await evaluate(`document.querySelector('#plugin-contributions [data-plugin="infinite.ai"]').click()`);
  await until(`document.getElementById('plugin-panel').dataset.runtime==='active' && document.querySelector('input[type="password"]')?.placeholder.includes('已保存')`, 'Saved API credential did not restore after reload');
  if (!await evaluate(`document.querySelector('[data-setting="model"]').value==='gpt-6.1-sol' && document.querySelector('[data-connection="provider"]').value==='https://provider.example/v1'`)) throw new Error('API configuration did not survive reload');
  await set('[data-field="prompt"]', '调整思考强度时保留的草稿');
  await evaluate(`document.querySelector('.plugin-effort-menu summary').click(); document.querySelector('.plugin-effort-menu button[data-value="high"]').click()`);
  await until(`document.querySelector('.plugin-effort-menu summary').textContent.includes('高') && document.querySelector('[data-setting="reasoning-effort"]').value==='high'`, 'Quick reasoning preference did not synchronize with settings');
  if (!await evaluate(`document.querySelector('[data-field="prompt"]').value==='调整思考强度时保留的草稿' && document.getElementById('plugin-panel').dataset.runtime==='active'`)) throw new Error('Reasoning change restarted the agent or erased its draft');
  await evaluate(`document.getElementById('open-plugins').click()`); await cardClick('infinite.ai','禁用'); await enable('infinite.ai',3);
  await evaluate(`document.querySelector('#plugin-contributions [data-plugin="infinite.ai"]').click()`);
  await until(`document.getElementById('plugin-panel').dataset.runtime==='active' && document.querySelector('input[type="password"]')?.placeholder.includes('已保存')`, 'Disabling or re-enabling erased saved credential');
  checks.push('enable grants declared capabilities; encrypted credential, base and model restore after reload and disable/re-enable');
  await chooseScope('document');
  await until(`!!document.querySelector('[data-field="prompt"]')`, 'AI scope did not reactivate');
  await evaluate(`[...document.querySelectorAll('.status-right button')].find(button => button.textContent.startsWith('Markdown')).click()`);
  await until(`!!document.querySelector('.cm-content')`, 'Cannot open source');
  await evaluate(`document.querySelector('.cm-content').focus()`);
  await send('Input.insertText', { text: 'alpha\n\nbeta' }, sessionId);
  await until(`window.InfiniteMarkdownEditor.getValue() === ${JSON.stringify('alpha\n\nbeta')}`, 'Source fixture missing');
  await evaluate(`[...document.querySelectorAll('.status-right button')].find(button => button.textContent === '所见即所得').click()`);
  await until(`!!document.querySelector('.ProseMirror') && !document.querySelector('[data-slot="dialog-content"]')`, 'Cannot return to rich mode');
  await pause(100);
  const setupProvider = async content => evaluate(`(() => {
    window.pluginRequests = [];
    window.pluginResponses = [
      { choices: [{ message: { content: null, tool_calls: [{ id: 'read', type: 'function', function: { name: 'read_document', arguments: '{}' } }] } }] },
      { choices: [{ message: { content: null, tool_calls: [{ id: 'write', type: 'function', function: { name: 'propose_edits', arguments: JSON.stringify({ summary: '审校两段', edits: [{ before: 'alpha', after: 'ALPHA' }, { before: 'beta', after: 'BETA' }] }) } }] } }] },
      { choices: [{ message: { content: ${JSON.stringify(content)} } }] }
    ];
    window.InfinitePluginNative = async request => { window.pluginRequests.push(JSON.parse(JSON.stringify(request))); return window.pluginResponses.shift(); };
  })()`);
  await setupProvider('只读回答\n\n### 文档检查\n\n已读取授权范围内的两个段落。\n\n- **结构**：内容分为两个段落，层次清晰。\n- **表达**：可以统一大小写与用词风格。\n\n切换到 Agent 模式后，我可以提出修改，供你审阅确认。'); await set('[data-field="prompt"]', '检查文档');
  await evaluate(`document.querySelector('[data-field="prompt"]').dispatchEvent(new KeyboardEvent('keydown', {key:'Enter',shiftKey:true,bubbles:true,cancelable:true}))`);
  if (!await evaluate(`window.pluginRequests.length === 0`)) throw new Error('Shift+Enter sent the message');
  await evaluate(`document.querySelector('[data-field="prompt"]').dispatchEvent(new KeyboardEvent('keydown', {key:'Enter',isComposing:true,bubbles:true,cancelable:true}))`);
  if (!await evaluate(`window.pluginRequests.length === 0`)) throw new Error('IME composition sent the message');
  await evaluate(`document.querySelector('[data-field="prompt"]').dispatchEvent(new KeyboardEvent('keydown', {key:'Enter',bubbles:true,cancelable:true}))`);
  await until(`document.querySelector('.plugin-extension-content')?.textContent.includes('只读回答')`, 'Chat did not complete through sandbox SDK');
  if (!await evaluate(`window.pluginRequests[0].body.reasoning_effort==='high' && document.querySelector('.plugin-effort-menu summary').textContent.includes('高')`)) throw new Error('Reasoning preference was not sent or restored');
  await evaluate(`document.querySelector('.plugin-effort-menu summary').click(); document.querySelector('.plugin-effort-menu button[data-value="auto"]').click()`);
  checks.push('reasoning effort is adjustable beside the model, persists across reactivation, preserves drafts, and reaches model requests');
  if (!await evaluate(`window.InfiniteMarkdownEditor.getValue() === ${JSON.stringify('alpha\n\nbeta')} && !window.pluginRequests[0].body.tools.some(t => t.function.name === 'propose_edits') && !document.querySelector('.plugin-preview')?.textContent.includes('确认应用')`)) throw new Error('Chat obtained write capabilities');
  checks.push('Chat service rejects forged writes at SDK and host boundaries');
  await set('[data-field="prompt"]', '切换侧栏草稿');
  await evaluate(`document.querySelector('.explorer-activity[aria-label="资源管理器"]').click()`);
  await until(`document.getElementById('plugin-panel').hidden && document.querySelector('.file-sidebar').dataset.panel === 'files'`, 'Explorer did not replace the plugin view');
  if (!await evaluate(`document.querySelector('#plugin-contributions [data-plugin="infinite.ai"]').getAttribute('aria-pressed') === 'false'`)) throw new Error('Plugin stayed highlighted in explorer view');
  await evaluate(`document.querySelector('#plugin-contributions [data-plugin="infinite.ai"]').click()`);
  await until(`!document.getElementById('plugin-panel').hidden && document.querySelector('#plugin-contributions [data-plugin="infinite.ai"]').getAttribute('aria-pressed') === 'true'`, 'Plugin did not reopen');
  if (!await evaluate(`document.querySelector('[data-field="prompt"]').value === '切换侧栏草稿' && document.querySelector('.plugin-node-timeline').textContent.includes('只读回答') && !document.querySelector('#workspace-sidebar-panel')`)) throw new Error('Sidebar switch lost draft or displays duplicate panels');
  await evaluate(`[...document.querySelectorAll('.tabs-row > button')].find(button=>button.textContent==='文件').click()`);
  await until(`document.querySelector('.file-sidebar').hidden`, 'Backstage did not hide shared sidebar');
  await evaluate(`[...document.querySelectorAll('.tabs-row > button')].find(button=>button.textContent==='开始').click()`);
  await until(`!document.querySelector('.file-sidebar').hidden && !!document.querySelector('.ProseMirror') && !document.getElementById('plugin-panel').hidden`, 'Shared sidebar did not survive backstage');
  if (!await evaluate(`document.querySelector('.plugin-node-timeline').textContent.includes('只读回答') && document.getElementById('plugin-panel').dataset.runtime === 'active'`)) throw new Error('Backstage destroyed plugin session');
  checks.push('file/plugin views are exclusive; drafts and active sessions survive navigation and backstage');
  await send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 1000, deviceScaleFactor: 1, mobile: false }, sessionId);
  await evaluate(`document.querySelector('.plugin-node-timeline').scrollTop=0`);
  const conversationShot = await send('Page.captureScreenshot', { format: 'png' }, sessionId);
  writeFileSync(join(output, 'agent-conversation.png'), Buffer.from(conversationShot.data, 'base64'));
  await send('Emulation.setDeviceMetricsOverride', { width: 1000, height: 800, deviceScaleFactor: 1, mobile: false }, sessionId);
  if (!await evaluate(`(() => { const box=document.querySelector('.plugin-node-composer').getBoundingClientRect(), row=document.querySelector('.plugin-node-composer > .plugin-node-row').getBoundingClientRect(); return box.height<=125 && row.height<=56 && row.right<=box.right && !document.querySelector('.plugin-node-composer select') && document.querySelector('.word-shell').classList.contains('theme-dark') && getComputedStyle(document.getElementById('plugin-panel')).colorScheme==='dark'; })()`)) throw new Error('Composer is oversized or native light controls leak into dark theme');
  await evaluate(`window.InfinitePluginNative = async () => { throw new Error('模型响应超时，请重试或缩小任务范围'); }`);
  await set('[data-field="prompt"]', '超时回归'); await click('发送');
  await until(`!!document.querySelector('.plugin-node-notice[role="alert"]') && document.getElementById('plugin-panel').dataset.runtime==='active' && !document.querySelector('.plugin-stop:not([hidden])')`, 'Timeout did not leave a recoverable inline error');
  if (!await evaluate(`document.querySelectorAll('.plugin-node-notice').length===1 && document.querySelector('.plugin-status').hidden && !document.querySelector('.plugin-node-details[open]') && document.querySelector('.plugin-node-composer').getBoundingClientRect().height<=125`)) throw new Error('Timeout duplicated messages, expanded logs or displaced composer');
  const errorShot=await send('Page.captureScreenshot',{format:'png'},sessionId);
  writeFileSync(join(output,'agent-dark-error.png'),Buffer.from(errorShot.data,'base64'));
  await set('[data-field="prompt"]', '重试时保留的下一条草稿');
  await evaluate(`window.InfinitePluginNative=async()=>({choices:[{message:{content:'重试已恢复'}}]})`);
  await click('重试');
  await until(`document.querySelector('.plugin-node-timeline').textContent.includes('重试已恢复') && !document.querySelector('.plugin-node-notice')`, 'Retry did not recover');
  if (!await evaluate(`document.querySelector('[data-field="prompt"]').value==='重试时保留的下一条草稿'`)) throw new Error('Retry erased the next draft');
  checks.push('dark plum: compact composer, themed menus, one inline timeout, retry preserves next draft');
  await evaluate(`(() => {
    window.pluginCancelled=false; window.pluginWaiting=false;
    window.InfinitePluginNative = (request, signal) => new Promise((resolve,reject) => {
      window.pluginWaiting=true; window.pluginLateReply=resolve;
      signal.addEventListener('abort', () => { window.pluginCancelled=true; reject(new Error('已停止请求')); }, {once:true});
    });
  })()`);
  const sendPosition = await evaluate(`document.querySelector('[data-action="send"]').getBoundingClientRect().toJSON()`);
  await set('[data-field="prompt"]', '停止回归'); await click('发送');
  await until(`window.pluginWaiting && document.querySelector('.plugin-node-timeline').textContent.includes('停止回归') && !!document.querySelector('.plugin-node-activity[data-status="running"]')`, 'User turn or progress missing while request is pending');
  await set('[data-field="prompt"]', '下一条草稿');
  const stopPosition = await evaluate(`document.querySelector('.plugin-stop').getBoundingClientRect().toJSON()`);
  if (!stopPosition.width || Math.abs(stopPosition.y - sendPosition.y) > 1
    || !await evaluate(`document.querySelector('[data-action="send"]').getClientRects().length && document.querySelector('[data-action="send"]').getAttribute('aria-label')==='加入队列'`)) throw new Error('Queue and Stop are not both available while running');
  for (const type of ['mousePressed', 'mouseReleased']) {
    await send('Input.dispatchMouseEvent', { type, button: 'left', clickCount: 1, x: stopPosition.x + stopPosition.width / 2, y: stopPosition.y + stopPosition.height / 2 }, sessionId);
  }
  await until(`window.pluginCancelled && document.querySelector('.plugin-node-timeline').textContent.includes('任务已停止。') && !document.querySelector('.plugin-panel-content').inert`, 'Stop did not abort and restore a usable conversation');
  if (!await evaluate(`document.querySelector('[data-field="prompt"]').value === '下一条草稿'`)) throw new Error('Stop discarded the next draft');
  await evaluate(`window.pluginLateReply({choices:[{message:{content:'迟到的响应'}}]})`);
  if (!await evaluate(`!document.querySelector('.plugin-node-timeline').textContent.includes('迟到的响应')`)) throw new Error('Late stopped response reached the conversation');
  checks.push('pending turn and tool progress visible, stop cancels network, preserves draft and rejects late results');
  await set('[data-field="prompt"]', '保留的输入草稿');
  await evaluate(`document.querySelector('[data-field="prompt"]').focus()`);
  await evaluate(`document.querySelector('.plugin-mode-bar > summary').click()`);
  await click('Agent · 可修改');
  await until(`document.querySelector('.plugin-mode-bar button[aria-pressed="true"]')?.textContent === 'Agent · 可修改' && document.getElementById('plugin-panel').dataset.runtime === 'active'`, 'Agent mode did not restart extension runtime');
  if (!await evaluate(`document.querySelector('.plugin-node-timeline').textContent.includes('只读回答') && document.querySelector('[data-field="prompt"]').value === '保留的输入草稿'`)) throw new Error('Changing mode discarded conversation or draft');
  checks.push('pinned composer, Enter/Shift+Enter/IME handling, mode changes preserve conversation and draft');
  await setupProvider('请审阅修改'); await set('[data-field="prompt"]', '精简两段'); await click('发送');
  await until(`document.querySelector('.plugin-preview')?.textContent.includes('确认应用全部修改') && ![...document.querySelectorAll('.plugin-preview button')].find(button => button.textContent === '确认应用全部修改').disabled`, 'Host review not produced');
  if (!await evaluate(`window.InfiniteMarkdownEditor.getValue() === ${JSON.stringify('alpha\n\nbeta')}`)) throw new Error('Plugin wrote before host approval');
  await until(`!document.querySelector('.plugin-stop:not([hidden])') && document.querySelector('.plugin-review-card').parentNode.classList.contains('plugin-node-changes') && document.querySelector('.plugin-review-card').parentNode.previousElementSibling.textContent.includes('请审阅修改')`, 'Review is not anchored after its own reply');
  if (!await evaluate(`(() => { const composer=document.querySelector('.plugin-node-composer').getBoundingClientRect(),panel=document.getElementById('plugin-panel').getBoundingClientRect(); return composer.bottom < panel.bottom && composer.top > panel.top && window.pluginRequests[0].url === 'https://provider.example/v1/chat/completions'; })()`)) throw new Error('Composer escaped the sidebar or connection was not applied');
  await evaluate(`document.querySelector('.plugin-preview').scrollIntoView({block:'nearest'})`);
  const previewShot = await send('Page.captureScreenshot', { format: 'png' }, sessionId);
  writeFileSync(join(output, 'agent-review.png'), Buffer.from(previewShot.data, 'base64'));
  await evaluate(`(() => { window.pluginHistoryResults=[]; const original=window.InfiniteWysiwygEditor.command; window.InfiniteWysiwygEditor.command=function(...args){const result=original.apply(this,args); window.pluginHistoryResults.push({args,result});return result;}; })()`);
  await evaluate(`document.querySelector('.plugin-diff').open=true; document.querySelector('.plugin-diff [data-view="split"]').click()`);
  if (!await evaluate(`!!document.querySelector('.ie-diff-body[data-view="split"] .ie-before') && !!document.querySelector('.ie-diff-body[data-view="split"] .ie-after')`)) throw new Error('Split diff view missing');
  await evaluate(`document.querySelector('.plugin-diff [data-view="after"]').click()`);
  await click('确认应用全部修改');
  await until(`window.InfiniteMarkdownEditor.getValue() === ${JSON.stringify('ALPHA\n\nBETA')} && document.querySelector('.ProseMirror').textContent === 'ALPHABETA'`, 'AI transaction not synchronized');
  await until(`!!document.querySelector('.ProseMirror .editor-change-add') && window.InfiniteChanges?.list().at(-1)?.status==='applied'`, 'Editor-owned rich change markers missing');
  await click('正文查看');
  await until(`!!document.querySelector('.editor-changes-inspector:not([hidden]) .ie-diff-remove') && !!document.querySelector('.editor-changes-inspector .ie-diff-add')`, 'Native document diff not opened from the conversation');
  await evaluate(`document.querySelector('.editor-changes-inspector [data-view="split"]').click()`);
  if (!await evaluate(`!!document.querySelector('.editor-changes-inspector .ie-diff-body[data-view="split"]') && window.InfiniteMarkdownEditor.getValue()===${JSON.stringify('ALPHA\n\nBETA')}`)) throw new Error('Native comparison changed document content');
  const nativeShot=await send('Page.captureScreenshot',{format:'png'},sessionId);
  writeFileSync(join(output,'editor-owned-changes.png'),Buffer.from(nativeShot.data,'base64'));
  await evaluate(`[...document.querySelectorAll('.editor-changes-inspector header button')].find(button=>button.textContent==='×').click()`);
  await evaluate(`document.getElementById('title-undo').click()`);
  await until(`window.InfiniteMarkdownEditor.getValue() === ${JSON.stringify('alpha\n\nbeta')} && document.querySelector('.ProseMirror').textContent === 'alphabeta'`, 'AI undo failed');
  await until(`window.InfiniteMarkdownEditor.historyStatus().redo && window.InfiniteMarkdownEditor.getScheduler().editRevision===window.InfiniteMarkdownEditor.getRevision()`, 'Undo did not settle before redo');
  await pause(300); await evaluate(`document.getElementById('title-redo').click()`);
  await until(`window.InfiniteMarkdownEditor.getValue() === ${JSON.stringify('ALPHA\n\nBETA')} && document.querySelector('.ProseMirror').textContent === 'ALPHABETA'`, 'AI redo failed');
  if (!await evaluate(`!!document.querySelector('.plugin-review-card') && document.querySelector('.plugin-diff [data-view="after"]').getAttribute('aria-selected')==='true' && document.querySelector('.plugin-review-heading').textContent.includes('已应用')`)) throw new Error('Applied review or its selected view disappeared');
  checks.push('host-owned file review: split/before/after tabs persist after apply; atomic rich undo and redo');
  await evaluate(`[...document.querySelectorAll('.status-right button')].find(button=>button.textContent.startsWith('Markdown')).click()`);
  await until(`!!document.querySelector('.cm-editor .editor-change-add')`, 'Editor changes did not survive switching to Markdown');
  await evaluate(`document.querySelector('.cm-editor .editor-change-marker').click()`);
  await until(`!!document.querySelector('.editor-changes-inspector:not([hidden])')`, 'Source change marker did not open native comparison');
  await evaluate(`window.InfiniteChanges.hide(); [...document.querySelectorAll('.status-right button')].find(button=>button.textContent==='所见即所得').click()`);
  await until(`!window.InfiniteMarkdownEditor.getScheduler().transition && !!document.querySelector('.ProseMirror .editor-change-add') && document.querySelector('.ProseMirror').textContent==='ALPHABETA'`, 'Rich changes did not survive switching back');
  checks.push('editor core: rich/source markers, native diff, conversation anchors and mode switches share one change record');
  if (!await evaluate(`Object.entries(localStorage).every(([key, value]) => !value.includes('browser-test-secret') && (key === 'infinite-editor.extension-global.infinite.ai' || !value.includes('精简两段')))`)) throw new Error('Credentials or transcript found outside the conversation archive');
  checks.push('credentials and conversations stay out of package/settings storage');
  await evaluate(`(() => {
    const native=async()=>({}); window.pluginStreamAborted=false;
    native.stream=async function*(request,signal){
      const encode=value=>new TextEncoder().encode('data: '+JSON.stringify(value)+'\\n\\n');
      signal.addEventListener('abort',()=>{window.pluginStreamAborted=true;},{once:true});
      yield encode({choices:[{index:0,delta:{content:'流式小说草稿：'},finish_reason:null}]});
      await new Promise(resolve=>{window.pluginTickStream=resolve;});
      yield encode({choices:[{index:0,delta:{content:'仍在生成…',reasoning_summary:'正在整理章节，接下来生成正文。'},finish_reason:null}]});
      await new Promise(resolve=>{window.pluginContinueStream=resolve;});
      yield encode({choices:[{index:0,delta:{content:'第一章\\n\\n完整的故事。'},finish_reason:'stop'}]});
      yield new TextEncoder().encode('data: [DONE]\\n\\n');
    }; window.InfinitePluginNative=native;
  })()`);
  await set('[data-field="prompt"]','测试逐步生成'); await click('发送');
  await until(`document.querySelector('.plugin-node-timeline').textContent.includes('流式小说草稿：') && !!document.querySelector('.plugin-stop:not([hidden])')`, 'Partial response did not appear before stream completion');
  if (!await evaluate(`(() => { const old=document.querySelector('.plugin-review-card'), next=[...document.querySelectorAll('.plugin-node-message[data-role="user"]')].find(node=>node.textContent.includes('测试逐步生成')); return old.parentNode.classList.contains('plugin-node-changes') && !!(old.compareDocumentPosition(next)&Node.DOCUMENT_POSITION_FOLLOWING); })()`)) throw new Error('An earlier change card moved below the next turn');
  if (!await evaluate(`!document.querySelector('[data-ui-id^="execution-"]').open`)) throw new Error('Execution must start collapsed');
  await evaluate(`(() => { window.liveInput=document.querySelector('[data-field="prompt"]'); window.liveStop=document.querySelector('.plugin-stop'); window.liveExecution=document.querySelector('[data-ui-id^="execution-"]'); window.liveExecution.querySelector('summary').click(); })()`);
  await set('[data-field="prompt"]', '排队的后续消息');
  await evaluate(`window.liveInput.dispatchEvent(new KeyboardEvent('keydown', {key:'Enter', bubbles:true, cancelable:true}))`);
  await until(`document.querySelector('.plugin-node-timeline').textContent.includes('待发送 · 1') && !document.querySelector('[data-field="prompt"]').value`, 'Composer cannot queue a message while streaming');
  if (!await evaluate(`window.liveInput===document.querySelector('[data-field="prompt"]') && window.liveStop===document.querySelector('.plugin-stop') && window.liveExecution===document.querySelector('[data-ui-id^="execution-"]') && window.liveExecution.open`)) throw new Error('Queue update replaced live controls or disclosure');
  const disclosure = await evaluate(`(() => { const summary=window.liveExecution.querySelector('summary'); summary.scrollIntoView({block:'center'}); const box=summary.getBoundingClientRect(); return {x:box.x+15,y:box.y+box.height/2}; })()`);
  await send('Input.dispatchMouseEvent', {type:'mousePressed',button:'left',clickCount:1,...disclosure},sessionId);
  await pause(120); // Cross the plugin's 100 ms preview throttle deterministically.
  await evaluate(`window.pluginTickStream()`);
  await until(`document.querySelector('.plugin-node-timeline').textContent.includes('仍在生成')`, 'Stream tick was not delivered');
  await send('Input.dispatchMouseEvent', {type:'mouseReleased',button:'left',clickCount:1,...disclosure},sessionId);
  if (!await evaluate(`!window.liveExecution.open && window.liveInput===document.querySelector('[data-field="prompt"]')`)) throw new Error('Real click was lost between stream chunks');
  await click('清空待发送');
  await set('[data-field="prompt"]', '尚未发送的中文草稿');
  await evaluate(`document.querySelector('[data-field="prompt"]').dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}))`);
  await evaluate(`window.pluginContinueStream()`);
  await pause(100);
  if (!await evaluate(`window.liveInput===document.querySelector('[data-field="prompt"]') && window.liveInput.value==='尚未发送的中文草稿'`)) throw new Error('Streaming interrupted Chinese composition');
  await evaluate(`document.querySelector('[data-field="prompt"]').dispatchEvent(new CompositionEvent('compositionend',{bubbles:true}))`);
  await until(`document.querySelector('.plugin-node-timeline').textContent.includes('完整的故事。') && !document.querySelector('.plugin-stop:not([hidden])')`, 'Stream did not finish cleanly');
  checks.push('streaming: live controls, queued follow-up, real mouse click across chunks, Chinese composition, collapsed thinking summaries');
  await evaluate(`window.pluginTickStream=null; window.pluginStreamAborted=false`);
  await set('[data-field="prompt"]', '中止流式回复'); await click('发送');
  await until(`window.pluginTickStream && [...document.querySelectorAll('.plugin-node-message')].at(-1)?.textContent.includes('流式小说草稿：') && !document.querySelector('.plugin-stop').hidden && !document.querySelector('[data-action="send"]').hidden`, 'Stop or queue submission was unavailable mid-stream');
  await click('停止任务');
  await until(`window.pluginStreamAborted && document.querySelector('.plugin-stop').hidden && !document.querySelector('[data-action="send"]').hidden && [...document.querySelectorAll('.plugin-node-message')].at(-2)?.textContent.includes('流式小说草稿：')`, 'Stopping a partial response did not preserve text and restore Send');
  checks.push('Stop and queue submission coexist during generation, and cancellation preserves partial text');
  await evaluate(`(() => {
    window.resourceCalls=0;
    window.InfinitePluginNative=async request=>{
      if(++window.resourceCalls===1) return {choices:[{message:{role:'assistant',tool_calls:[{id:'image-proposal',type:'function',function:{name:'propose_edits',arguments:JSON.stringify({summary:'在文档末尾插入图片',edits:[{before:'',after:'\\n\\n![示例](https://images.example.invalid/test.png)',at:null}]})}}]}}]};
      return {choices:[{message:{content:'图片建议已生成，请审阅并允许本次资源。'}}]};
    };
  })()`);
  await set('[data-field="prompt"]', '插入图片'); await click('发送');
  await until(`!!document.querySelector('.plugin-resource-review input') && !document.querySelector('.plugin-stop:not([hidden])')`, 'Image insertion was rejected instead of requesting approval');
  if (!await evaluate(`document.querySelector('.plugin-resource-review').textContent.includes('https://images.example.invalid/test.png') && [...document.querySelectorAll('.plugin-review-actions button')].some(button=>button.disabled) && !document.querySelector('.plugin-preview img') && !window.InfiniteMarkdownEditor.getValue().includes('![示例]')`)) throw new Error('Resource was active before approval');
  await evaluate(`document.querySelector('.plugin-resource-review input').click()`);
  await click('确认应用全部修改');
  await until(`window.InfiniteMarkdownEditor.getValue().includes('![示例]') && !document.querySelector('.plugin-resource-review input')`, 'User-approved image insertion failed');
  await evaluate(`document.getElementById('title-undo').click()`);
  await until(`!window.InfiniteMarkdownEditor.getValue().includes('![示例]')`, 'Image insertion was not undoable');
  checks.push('image insertion: passive URL review, explicit resource grant, source application and undo');
  writeFileSync(join(output, 'reference.md'), '# 附件参考\n\n附件中的专属上下文。');
  writeFileSync(join(output, 'reference.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jG1sAAAAASUVORK5CYII=', 'base64'));
  await evaluate(`(() => {
    window.contextRequests=[];
    window.InfinitePluginNative=async request=>{
      window.contextRequests.push(request);
      if(window.contextRequests.length===1) return {choices:[{message:{tool_calls:[{id:'auto-insert',type:'function',function:{name:'propose_edits',arguments:JSON.stringify({summary:'根据附件插入正文',edits:[{before:'',after:'附件批准测试\\n\\n',at:0}]})}}]}}]};
      return {choices:[{message:{content:'附件已读取，修改已自动应用。\\n\\n图片是一张编辑器截图，内容是**“苏格拉底会死”的逻辑推导**：\\n\\n### 逻辑链\\n\\n这是**结论：**从普遍规律出发。'}}]};
    };
  })()`);
  if (!await evaluate(`document.querySelectorAll('.plugin-node-composer .plugin-attachment-menu').length===1 && document.querySelectorAll('.plugin-node-composer .plugin-approval-menu').length===1`)) throw new Error('Composer add/approval entries missing or duplicated after mode changes');
  await evaluate(`document.querySelector('.plugin-attachment-menu > summary').click()`);
  const { root: contextRoot } = await send('DOM.getDocument', {}, sessionId);
  const { nodeId: contextUpload } = await send('DOM.querySelector', { nodeId: contextRoot.nodeId, selector: '.plugin-attachment-picker' }, sessionId);
  await send('DOM.setFileInputFiles', { nodeId: contextUpload, files: [join(output, 'reference.md'), join(output, 'reference.png')] }, sessionId);
  await until(`document.querySelectorAll('.plugin-attachment-chip').length===2`, 'Text/image attachments were not staged');
  await evaluate(`document.querySelector('.plugin-attachment-menu').open=false; document.querySelector('.plugin-approval-menu > summary').click()`);
  const contextShot = await send('Page.captureScreenshot', { format: 'png' }, sessionId);
  writeFileSync(join(output, 'agent-attachments-approval.png'), Buffer.from(contextShot.data, 'base64'));
  if (!await evaluate(`window.contextRequests.length===0 && document.querySelector('.plugin-attachment-chip img').src.startsWith('data:image/jpeg')`)) throw new Error('Staging sent context early or image was not normalized');
  await click('自动批准普通修改'); await set('[data-field="prompt"]', '');
  if (!await evaluate(`!document.querySelector('[data-action="send"]').disabled`)) throw new Error('Attachment-only message cannot be sent');
  await click('发送');
  await until(`window.contextRequests.length===2 && !document.querySelector('.plugin-stop:not([hidden])') && window.InfiniteMarkdownEditor.getValue().startsWith('附件批准测试')`, 'Auto approval did not apply and continue the task');
  if (!await evaluate(`window.contextRequests[0].body.messages.at(-1).content.some(part=>part.type==='image_url') && window.contextRequests[0].body.messages.at(-1).content.some(part=>part.text?.includes('附件中的专属上下文')) && [...document.querySelectorAll('.plugin-review-card')].at(-1).textContent.includes('自动') && !document.querySelector('.plugin-node-notice') && document.querySelectorAll('.plugin-attachment-chip').length===0`)) throw new Error('Submitted attachment payload or automatic approval review was incorrect');
  await until(`document.querySelector('.plugin-message-image img')?.naturalWidth>0`, 'Sent image thumbnail did not render');
  if (!await evaluate(`(() => { const message=document.querySelector('.plugin-message-image').closest('.plugin-node-message'); return !message.textContent.includes('附件：') && message.textContent.includes('reference.png') && [...document.querySelectorAll('.plugin-markdown strong')].some(node=>node.textContent==='“苏格拉底会死”的逻辑推导') && [...document.querySelectorAll('.plugin-markdown strong')].some(node=>node.textContent==='结论：'); })()`)) throw new Error('Sent attachment or CJK bold still renders as literal text');
  await evaluate(`document.querySelector('.plugin-message-image').click()`);
  await until(`!!document.querySelector('.plugin-attachment-viewer[open] > img') && document.querySelector('.plugin-attachment-viewer > img').naturalWidth>0`, 'Sent image did not open in preview');
  await evaluate(`document.querySelector('[aria-label="关闭附件预览"]').click()`);
  await evaluate(`document.querySelector('[aria-label="查看附件 reference.md"]').click()`);
  if (!await evaluate(`document.querySelector('.plugin-attachment-viewer pre').textContent.includes('附件中的专属上下文')`)) throw new Error('Sent text attachment cannot be inspected');
  await evaluate(`document.querySelector('[aria-label="关闭附件预览"]').click()`);
  await evaluate(`document.querySelector('.plugin-message-image').scrollIntoView({block:'start'})`);
  const sentShot=await send('Page.captureScreenshot',{format:'png'},sessionId);
  writeFileSync(join(output,'agent-sent-image-markdown.png'),Buffer.from(sentShot.data,'base64'));
  checks.push('sent image thumbnails and text previews; CJK quotation/punctuation bold renders without raw markers');
  if (!await evaluate(`(() => { const row=document.querySelector('.plugin-node-composer > .plugin-node-row'); return row.scrollWidth<=row.clientWidth+2; })()`)) throw new Error('Composer toolbar overflows with new controls');
  await evaluate(`[...document.querySelectorAll('.plugin-review-card')].at(-1).querySelector('[data-revert]').click()`);
  await until(`window.InfiniteMarkdownEditor.getValue()===${JSON.stringify('ALPHA\n\nBETA')} && ![...document.querySelectorAll('.plugin-review-card')].at(-1).querySelector('[data-revert]')`, 'Per-change native revert did not restore the document');
  await pause(300); await evaluate(`document.getElementById('title-undo').click()`);
  await until(`window.InfiniteMarkdownEditor.getValue().startsWith('附件批准测试')`, 'Per-change revert was not in the unified undo history');
  await pause(300); await evaluate(`document.getElementById('title-undo').click()`);
  await until(`window.InfiniteMarkdownEditor.getValue() === ${JSON.stringify('ALPHA\n\nBETA')}`, 'Automatically approved insertion is not undoable');
  await evaluate(`document.querySelector('.plugin-mode-bar > summary').click()`); await click('Chat · 只读');
  await until(`document.querySelector('.plugin-mode-bar button[aria-pressed="true"]')?.dataset.value==='chat' && document.getElementById('plugin-panel').dataset.runtime==='active'`, 'Chat did not activate');
  await evaluate(`window.contextRequests=[]; window.InfinitePluginNative=async request=>{window.contextRequests.push(request);return {choices:[{message:{content:'自动批准设置下仍然只读。'}}]};}`);
  await set('[data-field="prompt"]', '只读模式回归'); await click('发送');
  await until(`window.contextRequests.length===1 && !document.querySelector('.plugin-stop:not([hidden])')`, 'Readonly request did not finish');
  if (!await evaluate(`!window.contextRequests[0].body.tools.some(tool=>tool.function.name==='propose_edits') && window.InfiniteMarkdownEditor.getValue()===${JSON.stringify('ALPHA\n\nBETA')} && document.querySelector('.plugin-approval-menu summary').textContent.includes('自动批准')`)) throw new Error('Automatic approval bypassed Chat readonly mode');
  checks.push('composer + attaches real text/image files only on send; automatic approval continues, retains diff/undo, and Chat stays readonly');
  const drag = await evaluate(`(() => {
    const paragraph = [...document.querySelectorAll('.ProseMirror p')].find(p => p.textContent === 'ALPHA');
    paragraph.scrollIntoView({block:'center'});
    const range = document.createRange();
    const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT);
    range.selectNodeContents(walker.nextNode());
    const box = range.getBoundingClientRect();
    return { left: box.left + 1, right: box.right - 1, y: (box.top + box.bottom) / 2 };
  })()`);
  for (const [type, x] of [['mousePressed', drag.left], ['mouseMoved', (drag.left + drag.right) / 2], ['mouseMoved', drag.right], ['mouseReleased', drag.right]]) {
    await send('Input.dispatchMouseEvent', { type, x, y: drag.y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 }, sessionId);
  }
  await until(`document.getSelection().toString() === 'ALPHA'`, 'Mouse selection failed');
  await evaluate(`document.querySelector('[data-field="prompt"]').focus(); window.selectionRequests=[]; window.InfinitePluginNative=async request=>{window.selectionRequests.push(request);return {choices:[{message:{content:'已读取选区。'}}]};}`);
  await set('[data-field="prompt"]', '解释我选中的内容'); await click('发送');
  await until(`window.selectionRequests.length===1 && !document.querySelector('.plugin-stop:not([hidden])')`, 'Rich selection request did not finish');
  if (!await evaluate(`window.selectionRequests[0].body.messages[0].content.includes('范围：selection') && window.selectionRequests[0].body.messages[0].content.includes('"markdown":"ALPHA"') && window.selectionRequests[0].body.messages.at(-1).content.some(part=>part.text?.includes('当前选区')&&part.text?.endsWith('ALPHA'))`)) throw new Error('Rich selection was lost on composer focus');
  await evaluate(`[...document.querySelectorAll('.status-right button')].find(button => button.textContent.startsWith('Markdown')).click()`);
  await until(`!window.InfiniteMarkdownEditor.getScheduler().transition && !!document.querySelector('.cm-content') && !document.querySelector('[data-slot="dialog-content"]')`, 'Cannot open source for selection test');
  await evaluate(`window.InfiniteMarkdownEditor.search('BETA',0); window.selectionRequests=[];`);
  await set('[data-field="prompt"]', '解释这个新选区'); await click('发送');
  await until(`window.selectionRequests.length===1 && !document.querySelector('.plugin-stop:not([hidden])')`, 'Source selection request did not finish');
  if (!await evaluate(`window.selectionRequests[0].body.messages[0].content.includes('范围：selection') && window.selectionRequests[0].body.messages[0].content.includes('"markdown":"BETA"') && window.selectionRequests[0].body.messages.at(-1).content.some(part=>part.text?.includes('当前选区')&&part.text?.endsWith('BETA'))`)) throw new Error('Source selection was lost on composer focus');
  checks.push('rich and source selections survive composer focus and reach the first model request plus visible sent context');

  await set('[data-field="prompt"]', '留在第一段的草稿');
  const firstChat = await evaluate(`document.querySelector('[aria-label="历史会话"]').value`);
  await evaluate(`document.querySelector('button[aria-label="新会话"]').click()`);
  await until(`document.querySelector('.plugin-node-timeline')?.textContent.includes('一起完成这篇文档') && !document.querySelector('.plugin-node-message')`, 'New conversation did not clear the transcript');
  if (await evaluate(`document.querySelector('[data-field="prompt"]').value`)) throw new Error('New conversation inherited a draft');
  await set('[data-field="prompt"]', '独立的第二段对话'); await click('发送');
  await until(`document.querySelector('.plugin-node-message[data-role="assistant"]') && !document.querySelector('.plugin-stop:not([hidden])')`, 'Second conversation did not finish');
  const secondChat = await evaluate(`document.querySelector('[aria-label="历史会话"]').value`);
  await set('[aria-label="历史会话"]', firstChat, 'change');
  await until(`document.querySelector('.plugin-node-timeline')?.textContent.includes('解释这个新选区') && !document.querySelector('.plugin-node-timeline')?.textContent.includes('独立的第二段对话')`, 'First conversation was not restored');
  await until(`document.querySelector('[data-field="prompt"]')?.value === '留在第一段的草稿'`, 'Draft was not restored to the first conversation');
  await set('[aria-label="历史会话"]', secondChat, 'change');
  await until(`document.querySelector('.plugin-node-timeline')?.textContent.includes('独立的第二段对话') && !document.querySelector('.plugin-node-timeline')?.textContent.includes('解释这个新选区')`, 'Second conversation was not restored');
  await evaluate(`window.InfinitePlugins.unmount(); window.InfinitePlugins.mount()`);
  await until(`!!document.querySelector('#plugin-contributions [data-plugin="infinite.ai"]')`, 'Agent missing after host remount');
  await evaluate(`document.querySelector('#plugin-contributions [data-plugin="infinite.ai"]').click()`);
  await until(`document.querySelector('.plugin-node-timeline')?.textContent.includes('独立的第二段对话') && document.querySelector('[aria-label="历史会话"]')?.value === ${JSON.stringify(secondChat)}`, 'Active conversation was lost on host restart');
  checks.push('new and previous conversations retain their own messages and drafts, and the active transcript survives host restart');
  await evaluate(`window.InfinitePluginNative=async request=>({choices:[{finish_reason:'stop',message:{content:'修订后的独立回复'}}]})`);
  await set('[data-field="prompt"]', '未发送的第三条草稿');
  await evaluate(`document.querySelector('.plugin-node-message[data-role="user"] button[data-action="edit-message"]').click()`);
  await until(`document.querySelector('[data-field="edit-message"]')?.value==='独立的第二段对话'`, 'Inline edit did not load the original user message');
  await set('[data-field="edit-message"]', '编辑后的第二段对话');
  await evaluate(`document.querySelector('[data-field="edit-message"]').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}))`);
  await pause(100);
  if (!await evaluate(`!!document.querySelector('[data-field="edit-message"]') && document.querySelector('[data-field="prompt"]').value==='未发送的第三条草稿'`)) throw new Error('Inline editing interfered with the composer');
  await click('保存并重新生成');
  await until(`document.querySelector('.plugin-node-timeline')?.textContent.includes('修订后的独立回复') && !document.querySelector('.plugin-stop:not([hidden])')`, 'Edited message was not regenerated');
  if (!await evaluate(`document.querySelector('[data-field="prompt"]').value==='未发送的第三条草稿' && !document.querySelector('.plugin-node-timeline').textContent.includes('独立的第二段对话')`)) throw new Error('Edit retained the old prompt or cleared the composer draft');
  await evaluate(`document.querySelector('.plugin-node-message[data-role="assistant"] button[data-action="delete-message"]').click()`);
  await click('确认删除');
  await until(`!document.querySelector('.plugin-node-message[data-role="assistant"]')`, 'Deleting one reply failed to remove the assistant message');
  await evaluate(`document.querySelector('.plugin-node-message[data-role="user"] button[data-action="regenerate-message"]').click()`);
  await until(`document.querySelector('.plugin-node-message[data-role="assistant"]')?.textContent.includes('修订后的独立回复') && !document.querySelector('.plugin-stop:not([hidden])')`, 'Regeneration did not restore the reply');
  await evaluate(`document.querySelector('summary[aria-label="管理会话"]').click()`);
  await set('[aria-label="搜索会话内容"]', '编辑后的第二段');
  await until(`document.querySelectorAll('.plugin-history-title').length===1`, 'History search did not filter by transcript');
  await evaluate(`document.querySelector('.plugin-history-row button[aria-label^="管理 "]').click()`);
  await click('重命名');
  await set('[aria-label="会话名称"]', '第二段 · 已重命名');
  await click('保存名称');
  await until(`document.querySelector('[aria-label="历史会话"] option:checked')?.textContent.includes('已重命名')`, 'Conversation title did not update');
  await evaluate(`document.querySelector('summary[aria-label="管理会话"]').click()`);
  checks.push('message editing, independent composer draft, reply deletion, regeneration and conversation search/rename');
  // Use a fresh thread to exercise rollback on the real editor transaction path.
  await evaluate(`document.querySelector('button[aria-label="新会话"]').click()`);
  await until(`!document.querySelector('.plugin-node-message') && document.getElementById('plugin-panel').dataset.runtime==='active'`, 'Rollback fixture thread not ready');
  await evaluate(`document.querySelector('.plugin-mode-bar > summary').click()`);
  await click('Agent · 可修改');
  await until(`document.querySelector('.plugin-mode-bar button[aria-pressed="true"]')?.textContent==='Agent · 可修改' && document.getElementById('plugin-panel').dataset.runtime==='active'`, 'Rollback Agent mode not ready');
  await chooseScope('document');
  await evaluate(`document.querySelector('.plugin-approval-menu > summary').click()`);
  await click('自动批准普通修改');
  const originalRollbackSource = await evaluate(`window.InfiniteMarkdownEditor.getValue()`);
  await evaluate(`(() => {
    window.rollbackRequests=[];
    const call=(before,after,id)=>({choices:[{message:{content:null,tool_calls:[{id,type:'function',function:{name:'propose_edits',arguments:JSON.stringify({summary:'连续修订',edits:[{before,after,at:null}]})}}]}}]});
    const replies=[call('BETA','TEST','rollback-1'),call('TEST','DONE','rollback-2'),{choices:[{finish_reason:'stop',message:{content:'两组修改已应用'}}]}];
    window.InfinitePluginNative=async request=>{window.rollbackRequests.push(request);return replies.shift()};
  })()`);
  await set('[data-field="prompt"]', '连续修改两次'); await click('发送');
  await until(`window.InfiniteMarkdownEditor.getValue().includes('DONE') && !document.querySelector('.plugin-stop:not([hidden])') && document.querySelector('.plugin-node-message[data-role="assistant"]')?.textContent.includes('两组修改已应用')`, 'Rollback fixture changes were not applied');
  const changedRollbackSource = await evaluate(`window.InfiniteMarkdownEditor.getValue()`);
  await evaluate(`window.InfinitePluginNative=async request=>{window.rollbackSourceAtRequest=window.InfiniteMarkdownEditor.getValue();return {choices:[{finish_reason:'stop',message:{content:'撤销后重新生成完成'}}]}}`);
  await evaluate(`document.querySelector('.plugin-node-message[data-role="assistant"] button[data-action="regenerate-message"]').click()`);
  await until(`!!document.querySelector('button[data-action="confirm-turn-undo"]')`, 'User was not offered the rollback choice');
  await click('撤销正文修改并重新生成');
  await until(`window.InfiniteMarkdownEditor.getValue()===${JSON.stringify(originalRollbackSource)} && window.rollbackSourceAtRequest===${JSON.stringify(originalRollbackSource)} && document.querySelector('.plugin-node-message[data-role="assistant"]')?.textContent.includes('撤销后重新生成完成') && !document.querySelector('.plugin-stop:not([hidden])')`, 'Rollback did not finish before model regeneration');
  await evaluate(`document.getElementById('title-undo').click()`);
  await until(`window.InfiniteMarkdownEditor.getValue()===${JSON.stringify(changedRollbackSource)}`, 'Undo of the composed rollback was not one editor transaction');
  await until(`window.InfiniteMarkdownEditor.historyStatus().redo && window.InfiniteMarkdownEditor.getScheduler().editRevision===window.InfiniteMarkdownEditor.getRevision()`, 'Rollback undo did not settle');
  await pause(300);
  await evaluate(`document.getElementById('title-redo').click()`);
  await until(`window.InfiniteMarkdownEditor.getValue()===${JSON.stringify(originalRollbackSource)}`, 'Redo of the composed rollback changed unrelated text');
  checks.push('conversation rollback: explicit user choice, two overlapping edits undone before regeneration, unified editor undo/redo');
  await pause(1100); // Let the preceding burst of mocked tool calls clear the host's one-second RPC limit.
  await evaluate(`document.querySelector('button[aria-label="新会话"]').click()`);
  await until(`!document.querySelector('.plugin-node-message') && document.getElementById('plugin-panel').dataset.runtime==='active'`, 'Search fixture thread not ready');
  await evaluate(`(() => {
    window.nativeSearchRequests=[];
    window.InfinitePluginNative=async request=>{
      window.nativeSearchRequests.push({url:request.url,body:request.body,hasProviderKey:request.key==='browser-test-secret'});
      if (request.url.endsWith('/responses')) return {status:'completed',output:[{type:'web_search_call',status:'completed'},{type:'message',content:[{type:'output_text',text:'官方指南',annotations:[{type:'url_citation',title:'OSCOLA',url:'https://www.law.ox.ac.uk/oscola'}]}]}]};
      if (window.nativeSearchRequests.length===1) return {choices:[{message:{content:null,tool_calls:[{id:'native-web',type:'function',function:{name:'web_search',arguments:JSON.stringify({query:'OSCOLA official guide'})}}]}}]};
      return {choices:[{finish_reason:'stop',message:{content:'已查证牛津大学官方来源'}}]};
    };
  })()`);
  await set('[data-field="prompt"]', '联网查询 OSCOLA'); await click('发送');
  await until(`document.querySelector('.plugin-node-message[data-role="assistant"]')?.textContent.includes('已查证牛津大学官方来源') && !document.querySelector('.plugin-stop:not([hidden])')`, 'Native search did not finish');
  if (!await evaluate(`window.nativeSearchRequests.length===3 && window.nativeSearchRequests[1].url==='https://provider.example/v1/responses' && window.nativeSearchRequests[1].hasProviderKey && window.nativeSearchRequests[1].body.store===false && window.nativeSearchRequests[1].body.tools[0].type==='web_search' && window.nativeSearchRequests[2].body.messages.at(-1).content.includes('https://www.law.ox.ac.uk/oscola') && window.InfiniteMarkdownEditor.getValue()===${JSON.stringify(originalRollbackSource)}`)) throw new Error('Native search did not reuse provider credential, return cited result or preserve the document');
  checks.push('native web search uses the saved AI API credential, returns annotated source links and needs no Tavily key');
  await evaluate(`document.getElementById('open-plugins').click()`);
  await cardClick('infinite.ai', '禁用');
  await until(`!document.querySelector('#plugin-contributions [data-plugin="infinite.ai"]') && !!document.getElementById('open-plugins') && document.querySelector('.file-sidebar').dataset.panel === 'extensions'`, 'Disabling did not remove activity while retaining manager');
  checks.push('disable removes plugin icon immediately and leaves fixed manager available');
  await cardClick('infinite.ai', '卸载');
  await until(`!document.querySelector('.plugin-card[data-plugin="infinite.ai"]') && !document.querySelector('#plugin-contributions [data-plugin="infinite.ai"]')`, 'AI contributions survived uninstall');
  await evaluate(`document.querySelector('#plugin-contributions [data-plugin="example.document-tools"]').click()`);
  await until(`!!document.querySelector('.plugin-extension-content button')`, 'Non-AI plugin did not activate');
  await chooseScope('document');
  await until(`!![...document.querySelectorAll('.plugin-extension-content button')].find(button => button.textContent === '统计与大纲') && document.getElementById('plugin-panel').dataset.runtime === 'active'`, 'Non-AI UI missing');
  await click('统计与大纲');
  await until(`document.querySelector('.plugin-extension-content')?.textContent.includes('字符：11')`, 'Non-AI SDK command did not read document');
  checks.push('non-AI plugin works after AI package is fully uninstalled');
  // A separate, package-only plugin exercises the same public workspace API.
  const workspaceSource = `module.exports={async activate({api:sdk}){
    let version='';
    async function render(result=''){await sdk.ui.render('workspace',{type:'stack',children:[{type:'text',text:result||'通用 Workspace 接口'},...['create','update','remove'].map((id,i)=>({type:'button',text:['创建包内文件','更新包内文件','删除包内文件'][i],action:id}))]});}
    sdk.ui.onAction('create',async()=>{await sdk.package.status();await sdk.package.write('notes/api-test.txt','非 AI 插件创建',null);let file=await sdk.package.read('notes/api-test.txt');version=file.version;await sdk.package.write('data/raw.bin','AP8E',null,'base64');const binary=await sdk.package.read('data/raw.bin','base64');await sdk.package.delete('data/raw.bin',binary.version);await render('创建成功：'+file.content+'，二进制：'+binary.content);});
    sdk.ui.onAction('update',async()=>{await sdk.package.status();await sdk.package.write('notes/api-test.txt','更新后的包内内容',version);version=(await sdk.package.read('notes/api-test.txt')).version;await render('更新成功');});
    sdk.ui.onAction('remove',async()=>{await sdk.package.delete('notes/api-test.txt',version);await render('删除成功');});await render();}};`;
  const workspaceManifest = {apiVersion:2,id:'example.workspace',name:'Workspace API',version:'1.0.0',description:'非 AI 的公共 workspace 接口测试',engines:{infinite:'^2.0.0'},permissions:['package.read','package.write'],panels:[{id:'workspace',title:'Workspace',icon:'puzzle',modes:[{id:'read',title:'只读',access:'read'},{id:'edit',title:'可修改',access:'propose'}]}]};
  const workspacePackage = {format:'infinite-plugin',formatVersion:2,manifest:workspaceManifest,entry:'plugin.js',files:{'plugin.js':workspaceSource},integrity:{'plugin.js':createHash('sha256').update(workspaceSource).digest('hex')}};
  const workspacePath=join(output,'workspace.infplugin.json');writeFileSync(workspacePath,JSON.stringify(workspacePackage));
  await evaluate(`document.getElementById('open-plugins').click()`);
  const {root:workspaceRoot}=await send('DOM.getDocument',{},sessionId);
  const {nodeId:workspaceUpload}=await send('DOM.querySelector',{nodeId:workspaceRoot.nodeId,selector:'#plugin-panel input[type="file"]'},sessionId);
  await send('DOM.setFileInputFiles',{nodeId:workspaceUpload,files:[workspacePath]},sessionId);
  await until(`!!document.querySelector('.plugin-card[data-plugin="example.workspace"]')`,'Workspace test plugin not installed');
  await enable('example.workspace',2);
  await evaluate(`document.querySelector('#plugin-contributions [data-plugin="example.workspace"]').click()`);
  await until(`document.getElementById('plugin-panel').dataset.runtime==='active' && !![...document.querySelectorAll('.plugin-extension-content button')].find(el=>el.textContent==='创建包内文件')`,'Generic workspace plugin did not activate');
  await evaluate(`document.querySelector('.plugin-mode-bar > summary').click()`);await click('可修改');
  await until(`document.querySelector('.plugin-mode-bar button[aria-pressed="true"]')?.dataset.value==='edit' && document.getElementById('plugin-panel').dataset.runtime==='active'`,'Package-only plugin cannot enter editable mode');
  await evaluate(`document.querySelector('.plugin-approval-menu > summary').click()`);await click('自动批准普通修改');
  await click('创建包内文件');
  await until(`document.querySelector('.plugin-extension-content').textContent.includes('创建成功：非 AI 插件创建，二进制：AP8E')`,'Generic SDK did not create/read binary and text workspace files');
  await evaluate(`window.InfiniteSidebar.open('files')`);
  await until(`!!document.querySelector('.explorer-package-file[data-package-path="notes/api-test.txt"]')`,'Created file missing from shared package explorer');
  await evaluate(`document.querySelector('.explorer-package-file[data-package-path="notes/api-test.txt"]').click()`);
  await until(`document.querySelector('.package-member-surface[data-member-path="notes/api-test.txt"] .package-text-editor')?.value==='非 AI 插件创建'`,'Package explorer preview differs from SDK state');
  await evaluate(`document.querySelector('[data-member-tab="notes/api-test.txt"] .document-tab-close').click()`);
  await until(`!document.querySelector('.package-member-surface') && !!document.querySelector('.ProseMirror,.cm-editor')`, 'Document did not reopen after member tab closed');
  await evaluate(`document.querySelector('#plugin-contributions [data-plugin="example.workspace"]').click()`);
  await click('更新包内文件');await until(`document.querySelector('.plugin-extension-content').textContent.includes('更新成功')`,'Workspace overwrite failed');
  await click('删除包内文件');await until(`document.querySelector('.plugin-extension-content').textContent.includes('删除成功') && !document.querySelector('.explorer-package-file[data-package-path="notes/api-test.txt"]')`,'Workspace delete failed');
  await evaluate(`document.getElementById('open-plugins').click()`);await cardClick('example.workspace','卸载');
  checks.push('non-AI package-only plugin creates, reads, updates and deletes shared workspace files; binary Base64 and explorer preview agree');

  const apiSource = `const infinite=require('@infinite-editor/plugin-sdk');exports.activate=context=>{
    context.subscriptions.push(infinite.commands.registerCommand('example.api.insert',()=>{
      const editor=infinite.window.activeTextEditor;
      return editor.edit(edit=>edit.insert(editor.document.positionAt(editor.document.getText().length),'\\n\\n公开 API 插入'));
    }),infinite.commands.registerCommand('example.api.undo',()=>infinite.commands.executeCommand('undo')),
    infinite.dom.mount('.ribbon-panel',root=>{const button=document.createElement('button');button.dataset.apiDom='true';button.textContent='DOM 扩展按钮';button.onclick=()=>infinite.commands.executeCommand('example.api.insert');root.append(button);}));
    infinite.window.registerTreeDataProvider('api-tree',{getChildren:()=>['复用 API 成功'],getTreeItem:value=>new infinite.TreeItem(value)});
  };`;
  const apiManifest = manifestFromPackage({publisher:'example',name:'api',displayName:'公开 API 测试',description:'命令、正文、树形侧栏和主页面 DOM',version:'1.0.0',engines:{infinite:'^2.0.0'},contributes:{commands:[{command:'example.api.insert',title:'API 插入'},{command:'example.api.undo',title:'API 撤销'}],menus:{'editor/title':[{command:'example.api.undo'}]},views:{explorer:[{id:'api-tree',name:'API 侧栏'}]}}});
  const apiPackage = {format:'infinite-plugin',formatVersion:2,manifest:apiManifest,entry:'plugin.js',files:{'plugin.js':apiSource},integrity:{'plugin.js':createHash('sha256').update(apiSource).digest('hex')}};
  const apiPath=join(output,'api.infplugin.json');writeFileSync(apiPath,JSON.stringify(apiPackage));
  const {root:apiRoot}=await send('DOM.getDocument',{},sessionId),{nodeId:apiInput}=await send('DOM.querySelector',{nodeId:apiRoot.nodeId,selector:'.plugin-manager input[type=file]'},sessionId);
  await send('DOM.setFileInputFiles',{nodeId:apiInput,files:[apiPath]},sessionId);
  await until(`!!document.querySelector('.plugin-card[data-plugin="example.api"]')`,'Public API extension did not install');
  await cardClick('example.api','启用');
  await evaluate(`document.querySelector('#plugin-contributions [data-plugin="example.api"]').click()`);
  await until(`document.querySelector('.plugin-panel-content')?.textContent.includes('复用 API 成功') && !!document.querySelector('[data-api-dom]')`,'Public tree or main-page DOM extension failed');
  const beforeAPI = await evaluate(`window.InfiniteMarkdownEditor.getValue()`);
  await evaluate(`document.querySelector('[data-api-dom]').click()`);
  await until(`window.InfiniteMarkdownEditor.getValue().endsWith('公开 API 插入')`,'Public editor edit did not reach the Markdown model');
  await evaluate(`document.querySelector('[data-command="example.api.undo"]').click()`);
  await until(`window.InfiniteMarkdownEditor.getValue()===${JSON.stringify(beforeAPI)}`,'Public API edit did not share editor undo history');
  await evaluate(`document.getElementById('open-plugins').click()`);await cardClick('example.api','禁用');
  await until(`!document.querySelector('[data-api-dom]') && !document.querySelector('[data-command="example.api.undo"]')`,'Disabling did not clean public API contributions');
  await cardClick('example.api','卸载');
  checks.push('public SDK imports contribute a tree sidebar and main-page DOM button; edits share Markdown history and disabling cleans UI');

  const retiredCode = 'throw new Error("Old extension code must never execute");';
  const retiredHash = createHash('sha256').update(retiredCode).digest('hex');
  await evaluate(`(() => {const saved=JSON.parse(localStorage.getItem('infinite-editor.plugins.v2')),entry=saved.entries.find(entry=>entry.package.manifest.id==='example.document-tools');window.migrationExpected={enabled:entry.enabled,grants:entry.grants};entry.package.formatVersion=1;entry.package.manifest.apiVersion=1;entry.package.manifest.engines.infinite='^1.2.0';entry.package.manifest.version='1.1.0';entry.package.files['plugin.js']=${JSON.stringify(retiredCode)};entry.package.integrity['plugin.js']=${JSON.stringify(retiredHash)};localStorage.setItem('infinite-editor.migration-test',JSON.stringify(window.migrationExpected));localStorage.setItem('infinite-editor.plugins.v2',JSON.stringify(saved));})()`);

  await send('Page.reload', {}, sessionId);
  await until(`document.getElementById('plugin-panel')?.dataset.mounted === 'true'`, 'Host reload failed');
  await evaluate(`document.getElementById('open-plugins').click()`);
  await until(`document.querySelectorAll('.plugin-card').length === 2`, 'Uninstalled catalog package was reinstalled');
  if (!await evaluate(`!!document.querySelector('.plugin-card[data-plugin="example.document-tools"]') && !document.querySelector('#plugin-contributions [data-plugin="infinite.ai"]')`)) throw new Error('Host still depends on AI package');
  checks.push('AI uninstall persists across app reload; editor and manager remain available');
  if (!await evaluate(`(() => {const saved=JSON.parse(localStorage.getItem('infinite-editor.plugins.v2')),entry=saved.entries.find(item=>item.package.manifest.id==='example.document-tools'),expected=JSON.parse(localStorage.getItem('infinite-editor.migration-test'));return entry.package.formatVersion===2 && entry.enabled===expected.enabled && JSON.stringify(entry.grants)===JSON.stringify(expected.grants) && saved.removed.includes('infinite.ai');})()`)) throw new Error('Automatic migration lost extension state');
  await evaluate(`document.querySelector('#plugin-contributions [data-plugin="example.document-tools"]').click()`);
  await until(`document.getElementById('plugin-panel').dataset.runtime==='active' && !!document.querySelector('[data-action="inspect"]')`,'Migrated extension required reinstall or enabling');
  checks.push('v1 installed package automatically migrates on reload, preserving enablement, grants and uninstall markers without running old code');
  if (exceptions.length || missing.length) throw new Error(JSON.stringify({ exceptions, missing }));
  console.log(JSON.stringify({ ok: true, checks, output }));
} finally { browser.kill(); server.close(); }
