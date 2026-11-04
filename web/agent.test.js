import test from 'node:test';
import assert from 'node:assert/strict';
import { EditorAgent } from '../plugins/infinite-agent/src/agent.js';
const call = (name, args, id = 'call') => ({ id, type: 'function', function: { name, arguments: args } });
const completion = (content, calls) => ({ choices: [{ finish_reason: calls ? 'tool_calls' : 'stop', message: { content, ...(calls ? { tool_calls: calls } : {}) } }] });
function setup(replies, editable = false) {
  const requests = [], reads = [], outlines = [], writes = [], progress = [];
  const sdk = {
    context: { access: editable ? 'propose' : 'read', mode: editable ? 'agent' : 'chat', scope: 'document' },
    settings: { get: async () => ({ model: 'gpt-6.1-sol' }) },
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
