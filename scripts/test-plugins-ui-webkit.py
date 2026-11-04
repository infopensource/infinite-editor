"""Actual host/Worker/AI package UI in Linux desktop WebKitGTK, offline provider.
Run with /usr/bin/python3 scripts/test-plugins-ui-webkit.py.
"""
import base64
import json
import os
from pathlib import Path
import subprocess
import tempfile
import time

root = Path(__file__).resolve().parent.parent
output = Path(tempfile.mkdtemp(prefix="infinite-agent-webkit-ui-"))
package = base64.b64encode((root / "assets/plugins/infinite.ai.infplugin.json").read_bytes()).decode()
worker = json.dumps((root / "assets/plugin-worker.bundle.js").read_text())
entry = r'''
import { PluginRegistry } from './web/plugins/registry.js';
import { PluginHost } from './web/plugins/host.js';
import { ConnectionBroker } from './web/plugins/connections.js';
import { WorkerRuntime } from './web/plugins/runtime.js';
import { createPluginPanel } from './web/plugins/panel.js';
void (async () => {
 const report = value => window.webkit.messageHandlers.result.postMessage(JSON.stringify(value));
 let panel, workerURL;
 try {
  const pkg=JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(PACKAGE),c=>c.charCodeAt(0))));
  const data=new Map(), storage={getItem:k=>data.get(k),setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k)};
  const registry=new PluginRegistry(storage); await registry.load(); await registry.install(pkg);
  const id=pkg.manifest.id; registry.enable(id,true); for(const p of pkg.manifest.permissions)registry.grant(id,p,true);
  let mode='answer', requests=0;
  const native=async request=> {
   if(mode==='timeout')throw new Error('模型响应超时，请重试或缩小任务范围');
   requests++;
   if(requests===1)return {choices:[{message:{tool_calls:[{id:'read',type:'function',function:{name:'read_document',arguments:''}}]}}]};
   return {choices:[{message:{content:'### 文档建议\n\n这是**“文档结构”**，可以补充总结。\n\n- **表达**：精简重复内容，保留关键观点。'}}]};
  };
  const connections=new ConnectionBroker({storage,native:()=>native}); connections.setKey(id,'provider','offline-ui-test');
  workerURL=URL.createObjectURL(new Blob([WORKER],{type:'text/javascript'}));
  const snapshot={documentRevision:1,editRevision:1,markdown:'# 示例文档\n\n这是需要分析的正文。',selection:{anchor:0,head:0}};
  const host=new PluginHost({registry,connections,storage,editor:{snapshot:()=>structuredClone(snapshot),apply:()=>{throw new Error('No application in visual probe');}},createRuntime:options=>new WorkerRuntime({workerURL,...options})});
  let current='extensions'; window.InfiniteSidebar={current:()=>current,open:view=>{current=view;document.dispatchEvent(new CustomEvent('infinite:sidebar-changed',{detail:view}));},close:()=>{current='closed';}};
  panel=createPluginPanel({target:window,root:document.getElementById('plugin-panel'),host,registry,connections,catalog:new Map()});
  document.querySelector('#plugin-contributions button').click();
  const until=async predicate=>{for(let n=0;n<200;n++){if(predicate())return;await new Promise(r=>setTimeout(r,30));}throw new Error('UI did not settle');};
  await until(()=>host.state(id).status==='active');
  await host.configureAccess(id,{mode:'chat',scope:'document'});
  host.stageAttachment(id,{name:'image.png',kind:'image',url:'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jG1sAAAAASUVORK5CYII='});
  const context=host.captureAttachments(id);
  await host.invoke(id,'action','send',{values:{prompt:'帮我检查文档结构'},context});
  await until(()=>!host.state(id).pending);
  await until(()=>document.querySelector('.plugin-message-image img')?.naturalWidth>0);
  if(![...document.querySelectorAll('.plugin-markdown strong')].some(node=>node.textContent==='“文档结构”'))throw new Error('CJK bold rendered literally');
  document.querySelector('.plugin-message-image').click();
  await until(()=>document.querySelector('.plugin-attachment-viewer[open] > img')?.naturalWidth>0);
  document.querySelector('[aria-label="关闭附件预览"]').click();
  const paint=()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>setTimeout(resolve,80))));
  await paint();
  const get=()=>document.querySelector('.plugin-node-composer').getBoundingClientRect();
  if(get().height<80||get().height>125)throw new Error('Oversized native composer: '+get().height);
  if(document.querySelector('.plugin-node-composer select'))throw new Error('Native select leaked into toolbar');
  if(getComputedStyle(document.getElementById('plugin-panel')).colorScheme!=='dark')throw new Error('Dark theme not applied');
  mode='timeout'; await host.invoke(id,'action','send',{values:{prompt:'检查超时交互'}});
  await until(()=>document.querySelector('.plugin-node-notice')&&!host.state(id).pending);
  if(document.querySelectorAll('.plugin-node-notice').length!==1||!document.querySelector('.plugin-status').hidden)throw new Error('Duplicated native error');
  if(document.querySelector('details[data-ui-id][open]'))throw new Error('Execution log opened unexpectedly');
  const textarea=document.querySelector('textarea'); textarea.value='保留下一条草稿'; textarea.dispatchEvent(new Event('input',{bubbles:true}));
  await paint();
  const composer=get(), input=textarea.getBoundingClientRect(), send=document.querySelector('.plugin-submit:not([hidden])').getBoundingClientRect();
  if(send.bottom>composer.bottom||input.height<40||input.height>60||composer.height<80||composer.height>125)throw new Error('Native toolbar/input overflow');
  report({ok:true,engine:'WebKitGTK',composerHeight:composer.height,inputHeight:input.height,checks:['real isolated Worker and AI package','CJK quotation bold','sent image thumbnail and enlarged preview','empty read arguments normalized','dark composer <=125px','one themed toolbar','single recoverable inline error','draft retained']});
 }catch(error){const rect=selector=>{const el=document.querySelector(selector);if(!el)return null;const r=el.getBoundingClientRect(),c=getComputedStyle(el);return {x:r.x,y:r.y,w:r.width,h:r.height,display:c.display,height:c.height,minHeight:c.minHeight,flex:c.flex,position:c.position};};report({ok:false,error:String(error),viewport:[innerWidth,innerHeight],boxes:['body','.word-shell','.file-sidebar','#plugin-panel','.plugin-assistant','.plugin-panel-content','.plugin-node-conversation','.plugin-node-timeline','.plugin-node-composer','textarea'].map(s=>[s,rect(s)])});}
})();
'''.replace('PACKAGE', json.dumps(package)).replace('WORKER', worker)
# Bundle the production host, not a hand-built UI approximation.
builder = "import {build} from 'esbuild';let source='';for await(const chunk of process.stdin)source+=chunk;const result=await build({stdin:{contents:source,resolveDir:process.cwd(),sourcefile:'ui-fixture.js'},bundle:true,platform:'browser',format:'iife',write:false});process.stdout.write(result.outputFiles[0].text);"
bundle = subprocess.run(['node', '--input-type=module', '-e', builder], input=entry, text=True, capture_output=True, cwd=root, check=True).stdout
css = '\n'.join((root / p).read_text() for p in ['assets/styling/theme.css', 'assets/styling/word/base.css', 'assets/styling/word/file-explorer.css', 'assets/styling/word/plugins.css'])
html = '<!doctype html><meta charset="utf-8"><style>'+css+'\nbody{margin:0}.word-shell{display:flex;width:100%;height:100vh}.file-sidebar{height:100%}.plugin-panel{width:340px!important}.fixture-editor{flex:1;background:var(--ie-canvas-background)}</style><div class="word-shell theme-dark theme-plum"><aside class="file-sidebar"><nav class="explorer-activity-bar"><button class="explorer-activity" id="open-plugins" aria-label="插件管理">◇</button><div id="plugin-contributions"></div></nav><aside id="plugin-panel" class="plugin-panel"></aside></aside><div class="fixture-editor"></div></div><script>'+bundle.replace('</script','<\\/script')+'</script>'
os.environ.update(GDK_BACKEND='broadway', BROADWAY_DISPLAY=':32', WEBKIT_DISABLE_COMPOSITING_MODE='1')
server = subprocess.Popen(['broadwayd', ':32', '--port=18032'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(.4)
status = 1
try:
    if server.poll() is not None: raise RuntimeError('Broadway :32 unavailable')
    import gi
    gi.require_version('Gtk', '3.0'); gi.require_version('WebKit2', '4.1')
    from gi.repository import Gtk, WebKit2, GLib, Gdk
    Gtk.Settings.get_default().set_property("gtk-xft-dpi", 96 * 1024)
    Gdk.Screen.get_default().set_resolution(96)
    def snapshot_done(view, result, details):
        global status
        try:
            surface=view.get_snapshot_finish(result); surface.write_to_png(str(output/'agent-dark-webkit.png'))
            details['output']=str(output); print(json.dumps(details, ensure_ascii=False), flush=True); status=0 if details.get('ok') else 1
        except Exception as error: print(json.dumps({'ok':False,'error':str(error)}), flush=True)
        Gtk.main_quit()
    def message(manager, result):
        details=json.loads(result.get_js_value().to_string())
        view.get_snapshot(WebKit2.SnapshotRegion.VISIBLE, WebKit2.SnapshotOptions.NONE, None, snapshot_done, details)
    manager=WebKit2.UserContentManager(); manager.register_script_message_handler('result'); manager.connect('script-message-received::result',message)
    view=WebKit2.WebView(user_content_manager=manager)
    window=Gtk.Window(); window.set_default_size(880,720); window.add(view); window.show_all()
    view.load_html(html,'http://localhost/')
    GLib.timeout_add_seconds(25, lambda: (print(json.dumps({'ok':False,'error':'WebKit UI timeout'}),flush=True),Gtk.main_quit(),False)[-1])
    Gtk.main()
finally:
    server.terminate(); server.wait(timeout=5)
raise SystemExit(status)
