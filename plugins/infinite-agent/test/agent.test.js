import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { EditorAgent } from '../src/agent.js';

// Run the same editor contracts against the actual Rust helper when requested.
const binary = process.env.INFINITE_AGENT_RIG_TEST_BINARY;
async function connectRig(command) {
  assert.equal(command, 'app:infinite-agent-rig');
  const child = spawn(binary, [], { stdio: ['pipe', 'pipe', 'inherit'] });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let id = 0;
  const request = async (method, params = []) => {
    const current = ++id;
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: current, method, params }) + '\n');
    const line = await lines.next();
    assert.equal(line.done, false, 'Rig helper exited without a response');
    const response = JSON.parse(line.value);
    assert.equal(response.id, current);
    if (response.error) throw new Error(response.error.message);
    return response.result;
  };
  const dispose = () => child.stdin.end();
  try {
    assert.equal((await request('activate', [{}])).protocol, 1);
    return { request, dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}
const call = (name, args, id = 'call') => ({ id, type: 'function', function: { name, arguments: args } });
const completion = (content, calls) => ({ choices: [{ finish_reason: calls ? 'tool_calls' : 'stop', message: { content, ...(calls ? { tool_calls: calls } : {}) } }] });
function setup(replies, editable = false) {
  const requests = [], reads = [], outlines = [], writes = [], progress = [];
  const sdk = {
    ...(binary ? { process: { connect: connectRig } } : {}),
    context: { access: editable ? 'propose' : 'read', mode: editable ? 'agent' : 'chat', scope: 'document' },
    settings: { get: async () => ({ model: 'gpt-6.1-sol', 'execution-engine': binary ? 'rig' : 'javascript' }) },
    document: {
      open: async () => ({ id: 'session', length: 4 }),
      read: async (...args) => { reads.push(args); return { markdown: '原始正文', total: 4 }; },
      selection: async () => ({ markdown: '原始正文' }),
      outline: async (...args) => { outlines.push(args); return { headings: [] }; },
      propose: async (...args) => { writes.push(args); return { proposed: 1, applied: false }; },
    },
    network: { request: async (...args) => { requests.push(structuredClone(args[3])); const next = replies.shift(); if (next instanceof Error) throw next; return next; } },
  };
  const agent = new EditorAgent(sdk);
  return { agent, sdk, requests, reads, outlines, writes, progress, run: () => agent.run('梳理文档', item => progress.push(item)) };
}
test('compatible empty read arguments are normalized; strict schemas and serial tool calls are requested', async () => {
  for (const value of ['', '  ', null, undefined, {}, '{}']) {
    const h = setup([completion(null, [call('get_outline', value)]), completion('完成')]);
    assert.equal(await h.run(), '完成'); assert.equal(h.outlines.length, 1);
    assert.equal(h.requests[0].parallel_tool_calls, false);
    for (const tool of h.requests[0].tools) {
      assert.equal(tool.function.strict, true);
      assert.deepEqual(tool.function.parameters.required, Object.keys(tool.function.parameters.properties));
    }
    assert.deepEqual(h.progress.filter(p => p.name && p.kind !== 'detail').map(p => [p.kind, p.id]), [['start', 'call'], ['finish', 'call']]);
  }
});
test('empty/default/null read ranges use the authorized session and validated range; no write arguments are invented', async () => {
  for (const value of ['', '{}', { offset: null, length: null }]) {
    const h = setup([completion(null, [call('read_document', value)]), completion('完成')]);
    await h.run(); assert.deepEqual(h.reads, [['session', 0, 16000]]);
  }
  const h = setup([completion(null, [call('propose_edits', '')]), completion(null, [call('propose_edits', '')])], true);
  await assert.rejects(h.run(), /无效工具参数/); assert.equal(h.writes.length, 0); assert.equal(h.requests.length, 2);
});
test('malformed nonempty arguments are never evaluated or repaired; repeated errors stop after one correction', async () => {
  for (const raw of ['{', '```json\n{}\n```', 'globalThis.agentEscaped=true', '[]', '{"unexpected":1}']) {
    const h = setup([completion(null, [call('get_outline', raw)]), completion(null, [call('get_outline', raw)])]);
    await assert.rejects(h.run(), /无效工具参数/); assert.equal(h.requests.length, 2); assert.equal(h.outlines.length, 0);
    assert.equal(h.agent.active, false); assert.equal(globalThis.agentEscaped, undefined);
  }
});
test('repeated reads use a per-run cache and force a final answer; call IDs may repeat on a later gateway response', async () => {
  const h = setup([completion(null, [call('get_outline', '{}')]), completion(null, [call('get_outline', '')]), completion('已完成分析')]);
  assert.equal(await h.run(), '已完成分析'); assert.equal(h.outlines.length, 1); assert.equal(h.requests.length, 3); assert.equal(h.requests[2].tool_choice, 'none');
  assert.equal(h.progress.filter(p => p.kind === 'finish' && p.error).length, 0);
});
test('Chat cannot call write tools, including malformed or object arguments', async () => {
  const h = setup([completion(null, [call('propose_edits', { summary: 'bad', edits: [{ before: '原始正文', after: 'x' }] })]), completion('只读建议')]);
  assert.equal(await h.run(), '只读建议'); assert.equal(h.writes.length, 0); assert.match(h.requests[1].messages.at(-1).content, /无权/);
});
test('transport failures are surfaced without a hidden retry and active state is released', async () => {
  const h = setup([new Error('模型响应超时，请重试或缩小任务范围')]);
  await assert.rejects(h.run(), /模型响应超时/); assert.equal(h.requests.length, 1); assert.equal(h.agent.active, false);
});
test('document changes invalidate in-flight answers and read caches do not survive another run', async () => {
  const h = setup([completion(null, [call('read_document', '{}')]), completion('完成'), completion(null, [call('read_document', '{}')]), completion('再次完成')]);
  await h.run(); await h.run(); assert.equal(h.reads.length, 2);
  h.sdk.network.request = async () => { h.agent.reset(); return completion('旧文档回答'); };
  await assert.rejects(h.run(), /文档已改变/); assert.equal(h.agent.active, false);
});
test('editing the document cancels a waiting model stream', async () => {
  const h = setup([]);
  let started;
  const reading = new Promise(resolve => { started = resolve; });
  h.sdk.network.stream = async (_connection, _path, _body, _session, _event, signal) => {
    await new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      started();
    });
  };
  const run = h.run();
  const stopped = assert.rejects(run, /文档已改变/);
  await reading;
  h.agent.invalidate();
  await stopped;
  assert.equal(h.agent.active, false);
});

test('visible conversation restores the writing goal across mode changes and retries do not duplicate the last user turn', async () => {
  const h=setup([completion('我会继续创作')]);
  h.agent.restore([{role:'user',content:'写一篇小说'},{role:'assistant',content:'我会写一篇短篇。'},{role:'user',content:'梳理文档'}]);
  h.agent.invalidate(); await h.run();
  const messages=h.requests[0].messages;assert.ok(messages.some(m=>m.role==='user'&&m.content==='写一篇小说'));
  assert.equal(messages.filter(m=>m.role==='user'&&m.content==='梳理文档').length,1);
});
test('automatic application clears stale read caches and the same task continues using the renewed session', async () => {
  const h = setup([completion(null, [call('read_document', '{}')]), completion(null, [call('propose_edits', JSON.stringify({ summary: '更新', edits: [{ before: '原始正文', after: '新正文' }] }))]), completion(null, [call('read_document', '{}')]), completion('已自动修改')], true);
  h.sdk.document.propose = async () => ({ proposed: 1, applied: true, awaiting_user_review: false, length: 3 });
  assert.equal(await h.run(), '已自动修改'); assert.equal(h.reads.length, 2); assert.equal(h.requests.length, 4);
});

test('current selection is included before the first model request', async () => {
  const h = setup([completion('选区摘要')]);
  h.sdk.document.open = async () => ({ id: 'session', length: 20, selection: { anchor: 3, head: 7 } });
  h.sdk.document.selection = async () => ({ markdown: '选中的句子', truncated: false });
  await h.run(); assert.match(h.requests[0].messages[0].content, /选中的句子/);
});
test('search uses the separate configured connection and returns bounded source links to the model', async () => {
  const h = setup([completion(null, [call('web_search', { query: '最新资料' })]), completion('根据来源回答')]);
  const settings = h.sdk.settings.get;
  h.sdk.settings.get = async () => ({ ...await settings(), 'search-backend': 'tavily' });
  const complete = h.sdk.network.request, searches = [];
  h.sdk.network.request = async (...args) => {
    if (args[0] !== 'search') return complete(...args);
    searches.push(args); return { results: [{ title: '来源', url: 'https://example.com/report', content: 'x'.repeat(6000) }] };
  };
  await h.run(); assert.equal(searches.length, 1); assert.equal(searches[0][1], '/search'); assert.equal(searches[0][4], 'session');
  const result = JSON.parse(h.requests[1].messages.at(-1).content);
  assert.equal(result.results[0].url, 'https://example.com/report'); assert.equal(result.results[0].content.length, 4000);
});
test('file versions reach the host and Chat cannot write files', async () => {
  const version = 'a'.repeat(64);
  const h = setup([completion(null, [call('read_file', { path: 'notes.md', offset: null, length: null })]), completion(null, [call('write_file', { path: 'notes.md', content: 'new', expected: version })]), completion('已写入')], true);
  const writes = [];
  h.sdk.files = { status: async () => ({ available: true, root: 'work' }), read: async () => ({ content: 'old', version }), write: async (...args) => { writes.push(args); return { applied: true }; } };
  await h.run(); assert.deepEqual(writes, [['notes.md', 'new', version]]);
  const chat = setup([completion(null, [call('write_file', { path: 'notes.md', content: 'new', expected: null })]), completion('只读')]);
  chat.sdk.files = h.sdk.files; await chat.run(); assert.equal(writes.length, 1);
  assert.ok(!chat.requests[0].tools.some(t => t.function.name === 'write_file'));
});
test('disabled search and file tools are omitted and malicious calls cannot execute', async () => {
  const h = setup([completion(null, [call('web_search', { query: 'secret' })]), completion('已关闭')], true);
  h.sdk.settings.get = async () => ({ model: 'mock', 'search-enabled': false, 'files-enabled': false });
  h.sdk.files = { status: async () => { throw new Error('must not query status'); } };
  await h.run(); assert.ok(!h.requests[0].tools.some(t => ['web_search', 'read_file', 'write_file'].includes(t.function.name)));
  assert.match(h.requests[1].messages.at(-1).content, /无权/);
});

test('Agent can create, inspect and remove workspace files through the generic package SDK', async () => {
  const version = 'b'.repeat(64);
  const h = setup([
    completion(null, [call('list_package_files', { path: '' })]),
    completion(null, [call('write_package_file', { path: 'notes/plan.md', content: '# 计划', encoding: 'utf8', expected: null })]),
    completion(null, [call('read_package_file', { path: 'notes/plan.md', encoding: 'utf8', offset: null, length: null })]),
    completion(null, [call('delete_package_file', { path: 'notes/plan.md', expected: version })]), completion('已更新包内文件，等待保存文档'),
  ], true);
  const calls = [];
  h.sdk.package = { status: async () => ({ available: true, id: 'pkg' }), list: async () => ({ files: [] }),
    write: async (...args) => { calls.push(['write', ...args]); return { applied: true, saved: false }; },
    read: async (...args) => { calls.push(['read', ...args]); return { content: '# 计划', version }; },
    delete: async (...args) => { calls.push(['delete', ...args]); return { applied: true, saved: false }; } };
  await h.run(); assert.deepEqual(calls.map(item => item[0]), ['write', 'read', 'delete']);
  assert.deepEqual(calls[0], ['write', 'notes/plan.md', '# 计划', null, 'utf8']);
  assert.match(h.requests[0].messages[0].content, /保存文档/);
});

test('AI run binds its generation after the host flushes the last user input while opening a session', async () => {
  let agent, calls = 0;
  const sdk = {
    context: { access: 'read', mode: 'chat', scope: 'document' },
    document: { async open() { agent.reset(); return { id: 'after-flush', length: 5 }; } },
    settings: { async get() { return { model: 'mock' }; } },
    network: { async request() { calls++; return { choices: [{ message: { content: '读取完成' } }] }; } },
  };
  agent = new EditorAgent(sdk); assert.equal(await agent.run('读取当前内容'), '读取完成'); assert.equal(calls, 1);
});

test('Agent applies a package theme and proposes a separate editable cover', async () => {
  const expected = 'a'.repeat(64);
  const style = {
    paper: 'a4', language: 'chinese', font: 'cjk-serif', heading_font: 'cjk-sans',
    body_size_pt: 12, line_height: 1.5, paragraph_spacing_pt: 0, body_indent_em: 2,
    margins_mm: [25, 20, 25, 35], title_size_pt: 22, section_size_pt: 16,
    title_alignment: 'center', section_alignment: 'start', abstract_alignment: 'center',
    abstract_style: 'plain', abstract_label: '摘要', section_rule: false, hyphenation: false, accent: '#111111',
  };
  const h = setup([
    completion(null, [call('read_package_file', { path: 'custom.toml', encoding: 'utf8', offset: null, length: null })]),
    completion(null, [call('apply_paper_theme', { expected, name: '学位论文', ...style })]),
    completion(null, [call('propose_cover', { lines: [{ text: '示例大学', size_pt: 22, align: 'center', bold: true }] })]),
    completion('主题已应用，封面待审阅'),
  ], true);
  const themes = [];
  h.sdk.package = {
    status: async () => ({ available: true, layout: 'custom.toml' }),
    read: async () => ({ version: expected, content: '' }),
    applyTheme: async (...args) => { themes.push(args); return { applied: true, saved: false }; },
  };
  await h.run();
  assert.deepEqual(themes, [['custom.toml', { version: 1, id: 'agent-custom', name: '学位论文', style }, expected]]);
  assert.deepEqual(h.writes[0][2], [{ at: 0, before: '', after: '**<span style="font-size:22pt">示例大学</span>**<!-- infinite-editor:align=center -->\n\n<!-- infinite-editor:page-break -->\n\n' }]);
});

test('cover and theme tools respect scope, access and package availability', async () => {
  for (const [editable, scope, available] of [[false, 'document', true], [true, 'selection', true], [true, 'document', false]]) {
    const h = setup([completion('完成')], editable);
    h.sdk.context.scope = scope;
    h.sdk.package = { status: async () => ({ available, layout: 'layout.toml' }), applyTheme: async () => {} };
    await h.run();
    const names = h.requests[0].tools.map(t => t.function.name);
    assert.equal(names.includes('apply_paper_theme'), false);
    assert.equal(names.includes('propose_cover'), editable && scope === 'document');
  }
});

test('Claude gateway streams object inputs and empty placeholders before JSON deltas', async () => {
  const h = setup([], true);
  const settings = h.sdk.settings.get;
  h.sdk.settings.get = async () => ({ ...await settings(), model: 'anthropic/claude-sonnet-4-6' });
  h.sdk.network.stream = async (_, path, body, session, receive) => {
    h.requests.push(structuredClone(body));
    if (h.requests.length > 1) return receive(completion('完成'));
    const chunk = (tool, finish_reason = null) => receive({ choices: [{ delta: { tool_calls: [tool] }, finish_reason }] });
    await chunk({ index: 0, ...call('get_outline', {}, 'toolu_01') });
    await chunk({ index: 1, ...call('read_document', { offset: 1, length: 2 }, 'toolu_02') });
    await chunk({ index: 2, ...call('propose_edits', {}, 'toolu_03') });
    await chunk({ index: 2, function: { arguments: '{"summary":"更新","edits":[' } });
    await chunk({ index: 2, function: { arguments: '{"before":"原始正文","after":"新正文","at":0}]}' } }, 'tool_calls');
  };
  assert.equal(await h.run(), '完成');
  assert.equal(h.outlines.length, 1);
  assert.deepEqual(h.reads, [['session', 1, 2]]);
  assert.equal(h.writes.length, 1);
  assert.deepEqual(h.requests[1].messages.filter(m => m.role === 'tool').map(m => m.tool_call_id), ['toolu_01', 'toolu_02', 'toolu_03']);
});

test('Claude Agent uses the existing document tools and read-only restrictions', async () => {
  for (const editable of [false, true]) {
    const h = setup([], editable);
    h.sdk.settings.get = async () => ({ model: 'claude-sonnet-4-6', 'execution-engine': 'claude-agent' });
    h.sdk.network.claude = async (connection, body, session, execute) => {
      assert.equal(connection, 'provider'); assert.equal(session, 'session');
      assert.equal(body.tools.some(t => t.function.name === 'propose_edits'), editable);
      assert.equal((await execute({ id: '1', name: 'read_document', args: { offset: null, length: null } })).markdown, '原始正文');
      const result = await execute({ id: '2', name: 'propose_edits', args: { summary: '测试', edits: [{ before: '原始正文', after: '新正文', at: null }] } });
      assert.equal(!!result.error, !editable);
      assert.ok((await execute({ id: '3', name: 'Bash', args: {} })).error);
      return '完成';
    };
    assert.equal(await h.run(), '完成');
    assert.equal(h.requests.length, 0); assert.equal(h.reads.length, 1);
    assert.equal(h.writes.length, editable ? 1 : 0);
  }
});

test('auto mode falls back only on the first Claude client restriction', async () => {
  const restriction = new Error('当前服务要求使用标准 Claude Code 客户端（HTTP 400）。请切换到支持第三方编辑器的 API 服务，或联系服务商。');
  const h = setup([restriction], true);
  h.sdk.settings.get = async () => ({ model: 'claude-sonnet-4-6', 'execution-engine': 'auto' });
  let starts = 0;
  h.sdk.network.claude = async () => { starts++; return '完成'; };
  assert.equal(await h.run(), '完成'); assert.equal(starts, 1);
  const late = setup([completion(null, [call('get_outline', '{}')]), restriction], true);
  late.sdk.settings.get = h.sdk.settings.get;
  late.sdk.network.claude = h.sdk.network.claude;
  await assert.rejects(late.run(), /HTTP 400/);
  assert.equal(late.outlines.length, 1); assert.equal(starts, 1);
  const other = setup([restriction]);
  other.sdk.settings.get = async () => ({ model: 'gpt-6.1-sol', 'execution-engine': 'auto' });
  other.sdk.network.claude = h.sdk.network.claude;
  await assert.rejects(other.run(), /HTTP 400/); assert.equal(starts, 1);
});

test('Agent task plan is a validated local progress tool and never modifies the document', async () => {
  const steps = [{ description: '检查结构', status: 'in_progress' }, { description: '提出建议', status: 'pending' }];
  const h = setup([completion(null, [call('update_plan', { steps })]), completion('完成')], true);
  assert.equal(await h.run(), '完成');
  assert.deepEqual(h.progress.find(item => item.kind === 'plan').steps, steps);
  assert.equal(h.writes.length, 0);
  const bad = setup([completion(null, [call('update_plan', { steps: [{ description: '无效', status: 'invalid' }] })]), completion('已恢复')], true);
  await bad.run();
  assert.ok(!bad.progress.some(item => item.kind === 'plan'));
  assert.equal(bad.writes.length, 0);
});

test('search is advertised only when its declared connection has a credential', async () => {
  const missing = setup([completion('请配置 AI API 密钥')]);
  missing.sdk.network.status = async id => { assert.equal(id, 'provider'); return { configured: false }; };
  await missing.run();
  assert.ok(!missing.requests[0].tools.some(t => t.function.name === 'web_search'));
  assert.match(missing.requests[0].messages[0].content, /未配置 AI API 原生联网搜索 API 密钥/);
  const configured = setup([completion('完成')]);
  configured.sdk.network.status = async () => ({ configured: true });
  await configured.run();
  assert.ok(configured.requests[0].tools.some(t => t.function.name === 'web_search'));
});


test('native search reuses the provider connection and gives the main model actual source annotations', async () => {
  const h = setup([completion(null, [call('web_search', { query: 'OSCOLA' })]), completion('根据官方来源回答')]);
  const complete = h.sdk.network.request, searches = [];
  h.sdk.network.status = async id => ({ configured: id === 'provider' });
  h.sdk.network.request = async (...args) => {
    if (args[1] !== '/responses') return complete(...args);
    searches.push(args);
    return { status: 'completed', output: [
      { type: 'web_search_call', status: 'completed' },
      { type: 'message', content: [{ type: 'output_text', text: '官方资料 https://invented.example', annotations: [
        { type: 'url_citation', title: 'Oxford OSCOLA', url: 'https://www.law.ox.ac.uk/oscola' },
        { type: 'url_citation', url: 'javascript:invalid' },
        { type: 'url_citation', url: 'https://www.law.ox.ac.uk/oscola' },
      ] }] },
    ] };
  };
  await h.run();
  assert.equal(searches.length, 1);
  const [connection, path, method, body, session] = searches[0];
  assert.deepEqual([connection, path, method, session], ['provider', '/responses', 'POST', 'session']);
  assert.equal(body.model, 'gpt-6.1-sol');
  assert.deepEqual(body.tools, [{ type: 'web_search' }]);
  assert.equal(body.store, false);
  assert.equal(body.tool_choice, 'required');
  assert.match(body.input, /OSCOLA/);
  assert.doesNotMatch(body.input, /原始正文|梳理文档/);
  const result = JSON.parse(h.requests[1].messages.at(-1).content);
  assert.equal(result.results.length, 1);
  assert.equal(result.results[0].url, 'https://www.law.ox.ac.uk/oscola');
});

test('native search reports incomplete, unexecuted, and uncited responses as failures', async () => {
  for (const response of [
    { status: 'incomplete', output: [] },
    { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: 'https://example.org' }] }] },
    { status: 'completed', output: [{ type: 'web_search_call', status: 'completed' }] },
  ]) {
    const h = setup([completion(null, [call('web_search', { query: 'OSCOLA' })]), completion('无法验证')]);
    const complete = h.sdk.network.request;
    h.sdk.network.request = async (...args) => args[1] === '/responses' ? response : complete(...args);
    await h.run();
    assert.match(JSON.parse(h.requests[1].messages.at(-1).content).error, /联网搜索失败/);
    assert.ok(h.progress.some(item => item.name === 'web_search' && item.error));
  }
});
