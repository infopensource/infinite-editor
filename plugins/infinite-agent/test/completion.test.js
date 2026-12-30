import test from 'node:test';
import assert from 'node:assert/strict';
import { checkModel, complete } from '../src/completion.js';
const delta = content => ({ choices: [{ index: 0, delta: { content }, finish_reason: null }] });
test('stream completion previews text, assembles indexed tool arguments, and rejects an interrupted tool before execution', async () => {
  const events = [delta('正在创作'), {choices:[{index:0,delta:{tool_calls:[{index:0,id:'call',type:'function',function:{name:'propose_edits',arguments:'{"summary":"新小说","edits":[{"before":"","after":"# 标题\\n\\n'}}]}}]}, {choices:[{index:0,delta:{tool_calls:[{index:0,function:{arguments:'完整正文。"}]}'} }]},finish_reason:'tool_calls'}]}];
  const updates = []; const sdk={network:{stream:async(c,p,b,s,receive)=>{for(const event of events)await receive(event);}}};
  const response=await complete(sdk,{},'session',p=>updates.push(p));
  assert.equal(JSON.parse(response.choices[0].message.tool_calls[0].function.arguments).edits[0].after,'# 标题\n\n完整正文。');
  assert.ok(updates.some(p=>p.kind==='draft'&&p.content.includes('正文')));
  const interrupted={network:{stream:async(c,p,b,s,receive)=>receive(events[1])}};
  await assert.rejects(complete(interrupted,{},'session',()=>{}),/中断/);
});

test('provider errors stop partial streams and never expose reflected text', async () => {
  const event = { type: 'error', error: { type: 'overloaded_error', message: 'private data' } };
  const stream = async (connection, path, body, session, receive) => {
    await receive(delta('部分回复'));
    await receive(event);
  };
  for (const network of [{ stream }, { request: async () => event }]) {
    await assert.rejects(complete({ network }, {}, 'session', () => {}), error => {
      assert.match(error.message, /模型服务繁忙/);
      assert.doesNotMatch(error.message, /private data/);
      return true;
    });
  }
});

test('connection test requires a completed reply from the selected model without sending document data', async () => {
  const sdk = { network: { stream: async (connection, path, body, session, receive) => {
    assert.equal(connection, 'provider');
    assert.equal(path, '/chat/completions');
    assert.equal(session, null);
    assert.deepEqual(body, { model: 'claude-fable-5-2', stream: true, messages: [{ role: 'user', content: 'Reply only OK.' }] });
    await receive(delta('OK'));
    await receive({ choices: [{ finish_reason: 'stop', delta: {} }] });
  } } };
  await checkModel(sdk, 'claude-fable-5-2');
  sdk.network.stream = async () => { throw new Error('HTTP 400'); };
  await assert.rejects(checkModel(sdk, 'claude-fable-5-2'), /HTTP 400/);
  sdk.network.stream = async (c, p, b, s, receive) => receive({ choices: [{ finish_reason: 'stop', delta: {} }] });
  await assert.rejects(checkModel(sdk, 'claude-fable-5-2'), /未返回完整/);
});

test('Claude Agent model check uses the same engine without tools or document content', async () => {
  let calls = 0;
  const sdk = {
    settings: { get: async () => ({ 'execution-engine': 'claude-agent' }) },
    network: {
      claude: async (connection, body, session) => {
        assert.equal(connection, 'provider');
        assert.equal(session, null);
        assert.deepEqual(body.tools, []);
        assert.equal(body.messages.at(-1).content, 'Reply only OK.');
        calls++;
        return 'OK';
      },
      stream: async () => { throw new Error('当前服务要求使用标准 Claude Code 客户端（HTTP 400）。'); },
    },
  };
  await checkModel(sdk, 'claude-sonnet-4-6');
  sdk.settings.get = async () => ({ 'execution-engine': 'auto' });
  await checkModel(sdk, 'claude-sonnet-4-6');
  assert.equal(calls, 2);
});
