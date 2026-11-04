// Optional integration probe. Never receives a real editor document and never
// embeds credentials. Set INFINITE_PLUGIN_API_KEY in the process environment.
import { readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { QuickJSSandbox } from '../web/plugins/sandbox.js';
import { PluginRegistry } from '../web/plugins/registry.js';
import { PluginHost } from '../web/plugins/host.js';
import { ConnectionBroker } from '../web/plugins/connections.js';
const key = process.env.INFINITE_PLUGIN_API_KEY;
if (!key) { console.error('Set INFINITE_PLUGIN_API_KEY to run this optional probe.'); process.exit(2); }
const source = JSON.parse(await readFile('assets/plugins/infinite.ai.infplugin.json', 'utf8'));
const data = new Map(), storage = { getItem: key => data.get(key), setItem: (key, value) => data.set(key, value), removeItem: key => data.delete(key) };
const registry = new PluginRegistry(storage); await registry.load(); await registry.install(source);
const id = source.manifest.id; registry.enable(id, true); for (const p of source.manifest.permissions) registry.grant(id, p, true);
let requests = 0; const started = Date.now(), timings = [];
// urllib honors the configured development proxy and CA bundle. Production
// desktop uses reqwest; browser tests cover fetch and actual Worker execution.
const PY_HTTP = `import json,sys,urllib.request,urllib.error
class NoRedirect(urllib.request.HTTPRedirectHandler):
 def redirect_request(self,*args,**kwargs): return None
r=json.load(sys.stdin)
b=None if r['body'] is None else json.dumps(r['body']).encode()
q=urllib.request.Request(r['url'],data=b,method=r['method'],headers={'Authorization':'Bearer '+r['key'],'Content-Type':'application/json'})
try:
 with urllib.request.build_opener(NoRedirect).open(q,timeout=60) as response:
  raw=response.read(2097153)
  if len(raw)>2097152: raise ValueError()
  value=json.loads(raw)
 print(json.dumps({'ok':True,'value':value}))
except urllib.error.HTTPError as e:
 print(json.dumps({'ok':False,'error':'HTTP '+str(e.code)}))
except Exception:
 print(json.dumps({'ok':False,'error':'Network or response error'}))
`;
const native = (request, signal) => new Promise((resolve, reject) => {
  requests++;
  const requestStarted = Date.now();
  const child = spawn('python3', ['-c', PY_HTTP], { stdio: ['pipe', 'pipe', 'ignore'], signal });
  let output = '';
  child.stdout.on('data', value => { output += value; if (output.length > 3 * 1024 * 1024) child.kill(); });
  child.on('error', () => reject(new Error('Probe cancelled or unavailable')));
  child.on('close', () => {
    try { const reply = JSON.parse(output); timings.push({ seconds: Math.round((Date.now() - requestStarted) / 100) / 10, toolCalls: reply.value?.choices?.[0]?.message?.tool_calls?.length || 0 }); reply.ok ? resolve(reply.value) : reject(new Error(reply.error)); }
    catch { reject(new Error('Invalid probe response')); }
  });
  child.stdin.on('error', () => {}); child.stdin.end(JSON.stringify(request));
});

const PY_STREAM = `import json,sys,urllib.request,urllib.error,base64
class NoRedirect(urllib.request.HTTPRedirectHandler):
 def redirect_request(self,*args,**kwargs): return None
r=json.load(sys.stdin)
q=urllib.request.Request(r['url'],data=json.dumps(r['body']).encode(),method='POST',headers={'Authorization':'Bearer '+r['key'],'Content-Type':'application/json','Accept':'text/event-stream'})
try:
 with urllib.request.build_opener(NoRedirect).open(q,timeout=120) as response:
  size=0
  while True:
   chunk=response.read1(8192)
   if not chunk: break
   size+=len(chunk)
   if size>2097152: raise ValueError()
   print(json.dumps({'chunk':base64.b64encode(chunk).decode()}),flush=True)
 print(json.dumps({'done':True}),flush=True)
except urllib.error.HTTPError as e:
 print(json.dumps({'error':'HTTP '+str(e.code)}),flush=True)
except Exception:
 print(json.dumps({'error':'Stream network or response error'}),flush=True)
`;
let streamingRequests = 0, previewed = false;
native.stream = async function* (request, signal) {
  requests++; streamingRequests++; const begin=Date.now(); let first;
  const child=spawn('python3',['-c',PY_STREAM],{stdio:['pipe','pipe','ignore'],signal});
  const abortError=()=>{}; child.on('error',abortError); child.stdin.on('error',()=>{});child.stdin.end(JSON.stringify(request));
  let buffer='';
  try {
    for await(const part of child.stdout) {
      buffer+=part.toString(); let index;
      while((index=buffer.indexOf('\n'))>=0) {
        const message=JSON.parse(buffer.slice(0,index));buffer=buffer.slice(index+1);
        if(message.error)throw new Error(message.error);
        if(message.chunk) { first??=Date.now();yield new Uint8Array(Buffer.from(message.chunk,'base64')); }
      }
    }
  } finally { streamingRequests--; timings.push({seconds:Math.round((Date.now()-begin)/100)/10,firstByteSeconds:first?Math.round((first-begin)/100)/10:null}); if(child.exitCode===null)child.kill(); }
};

const connections = new ConnectionBroker({ storage, native: () => native });
connections.saveConfig(source.manifest, { settings: { model: process.env.INFINITE_PLUGIN_MODEL || 'gpt-6.1-sol' },
  bases: { provider: process.env.INFINITE_PLUGIN_BASE || source.manifest.connections[0].defaultBase } });
connections.setKey(id, 'provider', key);
class Runtime {
  constructor(options) { this.options = options; }
  async start(source, context) { this.vm = await QuickJSSandbox.create({ ...this.options, context }); await this.vm.start(source); }
  invoke(...args) { return this.vm.invoke(...args); }
  dispose() { this.vm?.dispose(); }
}
let applied = false; const chat = process.env.INFINITE_PLUGIN_LIVE_MODE === 'chat', novel = process.env.INFINITE_PLUGIN_LIVE_MODE === 'novel';
const snapshot = { documentRevision: 1, editRevision: 1, markdown: '# 插件联调\n\n原始句子。', selection: { anchor: 0, head: 0 } };
if(novel)snapshot.markdown='';
const host = new PluginHost({ registry, connections, storage, changed:()=>{const tree=host.states.get(id)?.trees.get('assistant');if(streamingRequests&&JSON.stringify(tree||{}).includes('assistant'))previewed=true;}, createRuntime: options => new Runtime(options),
  editor: { snapshot: () => structuredClone(snapshot), apply: () => { applied = true; return { ok: true, changed: true }; } } });
try {
  await host.openPanel(id, 'assistant'); await host.configureAccess(id, { mode: chat ? 'chat' : 'agent', scope: 'document' });
  await host.invoke(id, 'action', 'send', { values: { prompt: novel ? '帮我生成一篇约800字的完整短篇小说，要求标题、章节、段落排版详略得当，直接提出写入当前空文档的修改建议。' : chat ? '请先读取授权范围的文档，梳理结构与主要观点，并指出可以改进的地方。' : '请先读取当前文档，再调用 propose_edits，将唯一一处“原始句子。”改为“修改后的句子。”，保留标题，不作其他修改。完成后等待我确认。' } });
  const proposals = [...host.state(id).proposals.values()];
  const tree = host.state(id).trees.get('assistant'), nodes = [];
  const walk = item => { if (item) { nodes.push(item); for (const child of item.children || []) walk(child); } }; walk(tree);
  const answered = host.state(id).viewState?.conversation?.at(-1)?.role === 'assistant';
  console.log(JSON.stringify({ connected: requests > 0, requests, proposed: proposals.map(p => p.edits.length),
    answered, streamedPreview: previewed, draftCharacters: proposals.reduce((sum,p)=>sum+p.edits.reduce((n,e)=>n+e.insert.length,0),0), toolFailures: nodes.filter(n => n.type === 'activity' && n.status === 'error').length,
    timings, seconds: Math.round((Date.now() - started) / 100) / 10, applied,
    error: nodes.find(n => n.type === 'notice' && n.tone === 'error')?.text?.split(key).join('[redacted]') }));
  if (!(chat ? answered : proposals.length) || applied) process.exitCode = 1;
} catch (error) {
  console.log(JSON.stringify({ success: false, requests, error: String(error.message).split(key).join('[redacted]') })); process.exitCode = 1;
} finally { host.dispose(); }
