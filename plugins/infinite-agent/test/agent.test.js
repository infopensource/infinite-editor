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
