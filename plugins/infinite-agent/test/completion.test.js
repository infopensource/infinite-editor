import test from 'node:test';
import assert from 'node:assert/strict';
import { complete } from '../src/completion.js';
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
