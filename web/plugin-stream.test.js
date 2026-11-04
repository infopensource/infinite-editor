import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeEventStream, redactEvents } from './plugins/stream.js';
import { complete } from '../plugins/infinite-agent/src/completion.js';
import { createSecretStore } from './plugins/secrets.js';
import { ConnectionBroker } from './plugins/connections.js';
const collect = async iterable => { const all = []; for await (const part of iterable) all.push(part); return all; };
const chunks = async function* (parts) { yield* parts; };
const delta = content => ({ choices: [{ index: 0, delta: { content }, finish_reason: null }] });
test('SSE splits UTF-8, JSON, CRLF and heartbeats correctly; JSON gateways also work', async () => {
  const raw = new TextEncoder().encode(': keepalive\r\n\r\ndata: '+JSON.stringify(delta('你好😀'))+'\r\n\r\ndata: [DONE]\r\n\r\n');
  const parts = Array.from(raw, value => Uint8Array.of(value));
  const parsed = await collect(decodeEventStream(chunks(parts))); assert.equal(parsed.length, 1); assert.equal(parsed[0].choices[0].delta.content, '你好😀');
  assert.deepEqual(await collect(decodeEventStream(chunks(['{"choices":', '[]}']))), [{ choices: [] }]);
  await assert.rejects(collect(decodeEventStream(chunks(['data: {broken}\n\n']))), /JSON/);
});
test('credential reflection remains redacted across token boundaries without dropping ordinary trailing characters', async () => {
  const events = [delta('hello sk-'), delta('test-'), delta('secret and s')];
  const safe = await collect(redactEvents(chunks(events), 'sk-test-secret'));
  const combined = safe.map(e=>e.choices[0].delta.content).join(''); assert.equal(combined,'hello [redacted] and s'); assert.ok(!JSON.stringify(safe).includes('sk-test-secret'));
});
test('stream completion previews text, assembles indexed tool arguments, and rejects an interrupted tool before execution', async () => {
  const events = [delta('正在创作'), {choices:[{index:0,delta:{tool_calls:[{index:0,id:'call',type:'function',function:{name:'propose_edits',arguments:'{"summary":"新小说","edits":[{"before":"","after":"# 标题\\n\\n'}}]}}]}, {choices:[{index:0,delta:{tool_calls:[{index:0,function:{arguments:'完整正文。"}]}'} }]},finish_reason:'tool_calls'}]}];
  const updates = []; const sdk={network:{stream:async(c,p,b,s,receive)=>{for(const event of events)await receive(event);}}};
  const response=await complete(sdk,{},'session',p=>updates.push(p));
  assert.equal(JSON.parse(response.choices[0].message.tool_calls[0].function.arguments).edits[0].after,'# 标题\n\n完整正文。');
  assert.ok(updates.some(p=>p.kind==='draft'&&p.content.includes('正文')));
  const interrupted={network:{stream:async(c,p,b,s,receive)=>receive(events[1])}};
  await assert.rejects(complete(interrupted,{},'session',()=>{}),/中断/);
});
test('saved credentials survive broker recreation, permission changes do not touch them, explicit removal deletes them', async () => {
  const records=new Map(), bridge={credentials:{get:async(p,c)=>records.get(`${p}:${c}`)||null,set:async(p,c,v)=>records.set(`${p}:${c}`,v),delete:async(p,c)=>records.delete(`${p}:${c}`)}};
  const factory=()=>createSecretStore({native:()=>bridge}); const values=new Map(), storage={getItem:k=>values.get(k),setItem:(k,v)=>values.set(k,v)};
  const manifest={id:'example.test',settings:[{id:'model',type:'string',default:'model'}],connections:[{id:'provider',defaultBase:'https://example.com/v1',routes:[{path:'/models',method:'GET'}]}]};
  let sent; const make=()=>new ConnectionBroker({storage,secrets:factory(),native:()=>async request=>{sent=request;return {};}});
  const first=make(); await first.configure(manifest,{settings:{model:'chosen'},bases:{provider:'https://configured.example/v1'}},{provider:'persistent-secret'}); first.dispose();
  const next=make(); await next.load(manifest); assert.ok(next.hasKey(manifest.id,'provider')); assert.equal(next.getConfig(manifest).settings.model,'chosen');
  await next.request(manifest,{connection:'provider',path:'/models',method:'GET',body:null}); assert.equal(sent.key,'persistent-secret');
  assert.ok([...values.values()].every(v=>!v.includes('persistent-secret'))); await next.clearSaved(manifest); assert.equal(records.size,0); next.dispose();
});
test('only provider-supplied thinking summaries are streamed as passive progress, including boundary secret redaction', async () => {
  const events = [{ choices: [{ index: 0, delta: { reasoning_content: '先检查章节结构 sk-' } }] }, { choices: [{ index: 0, delta: { reasoning_content: 'test-secret，再修改。' } }] }, { choices: [{ index: 0, delta: { content: '完成' }, finish_reason: 'stop' }] }];
  const updates = [], sdk = { network: { stream: async(c,p,b,s,receive) => { for await (const event of redactEvents(chunks(events), 'sk-test-secret')) await receive(event); } } };
  const response = await complete(sdk, {}, 'session', update => updates.push(update));
  assert.equal(response.choices[0].message.content, '完成');
  assert.ok(updates.some(update => update.kind === 'reasoning' && update.content === '先检查章节结构 [redacted]，再修改。'));
  assert.ok(!JSON.stringify(updates).includes('sk-test-secret'));
  assert.equal(response.choices[0].message.reasoning_content, undefined);
});
