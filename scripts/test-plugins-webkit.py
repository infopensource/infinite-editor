"""Optional Linux WebKitGTK smoke test for the shipped QuickJS Worker.

Run with /usr/bin/python3 scripts/test-plugins-webkit.py.
Requires GTK3, WebKit2GTK 4.1, PyGObject and broadwayd; no AI service is used.
"""
import json
import os
from pathlib import Path
import subprocess
import time

os.environ.update(GDK_BACKEND="broadway", BROADWAY_DISPLAY=":31", WEBKIT_DISABLE_COMPOSITING_MODE="1")
server = subprocess.Popen(["broadwayd", ":31", "--port=18031"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(0.4)
status = 1
try:
    if server.poll() is not None:
        raise RuntimeError("Broadway test display :31 is unavailable")
    import gi
    gi.require_version("Gtk", "3.0")
    gi.require_version("WebKit2", "4.1")
    from gi.repository import Gtk, WebKit2, GLib

    def message(manager, reply):
        global status
        result = json.loads(reply.get_js_value().to_string())
        print(json.dumps(result, ensure_ascii=False), flush=True)
        status = 0 if result.get("ok") else 1
        Gtk.main_quit()

    worker = Path("assets/plugin-worker.bundle.js").read_text()
    script = r"""
    void (async () => {
      const report = value => window.webkit.messageHandlers.plugins.postMessage(JSON.stringify(value));
      const workerURL = URL.createObjectURL(new Blob([WORKER_SOURCE], {type:'text/javascript'}));
      const workers = [];
      const make = () => {
        const worker = new Worker(workerURL), pending = new Map(); let sequence = 0;
        workers.push(worker);
        worker.onmessage = ({data}) => {
          if(data.type === 'rpc') worker.postMessage({type:'reply',id:data.id,value:null});
          else if(data.type === 'result') {
            const item=pending.get(data.id); if(!item)return;
            pending.delete(data.id); data.error?item.reject(new Error(data.error)):item.resolve(data.value);
          } else if(data.type === 'fatal') for(const item of pending.values())item.reject(new Error(data.error));
        };
        worker.onerror = error => { error.preventDefault(); for(const item of pending.values())item.reject(new Error(error.message)); };
        return data => new Promise((resolve,reject)=>{const id=++sequence;pending.set(id,{resolve,reject});worker.postMessage({...data,id});});
      };
      try {
        const first=make(), second=make();
        const source=`var InfinitePluginModule={activate(sdk){
          sdk.commands.register('probe',()=>({dom:typeof document,network:typeof fetch,process:typeof process,escape:Function('return typeof fetch')(),plugin:sdk.context.pluginId}));
          sdk.commands.register('loop',()=>{while(true){}});
        }};`;
        await first({type:'start',source,context:{pluginId:'example.first',access:'read'}});
        await second({type:'start',source,context:{pluginId:'example.second',access:'read'}});
        const probe=await first({type:'invoke',kind:'command',name:'probe'});
        if([probe.dom,probe.network,probe.process,probe.escape].some(value=>value!=='undefined'))throw new Error('Guest escaped isolation');
        let interrupted=false;
        try{await first({type:'invoke',kind:'command',name:'loop'});}catch{interrupted=true;}
        if(!interrupted)throw new Error('CPU loop was not interrupted');
        const other=await second({type:'invoke',kind:'command',name:'probe'});
        if(other.plugin!=='example.second')throw new Error('Cross-plugin isolation failed');
        report({ok:true,engine:'WebKitGTK',checks:['QuickJS Worker startup','DOM/network/Function isolation','CPU interruption','independent plugin survives']});
      } catch(error) {report({ok:false,error:String(error)});}
      finally {for(const worker of workers)worker.terminate();URL.revokeObjectURL(workerURL);}
    })();
    """.replace("WORKER_SOURCE", json.dumps(worker))

    def loaded(view, event):
        if event != WebKit2.LoadEvent.FINISHED:
            return
        def evaluated(view, reply, unused):
            try:
                view.evaluate_javascript_finish(reply)
            except Exception as error:
                print(json.dumps({"ok": False, "error": str(error)}), flush=True)
                Gtk.main_quit()
        view.evaluate_javascript(script, -1, None, None, None, evaluated, None)

    manager = WebKit2.UserContentManager()
    manager.register_script_message_handler("plugins")
    manager.connect("script-message-received::plugins", message)
    view = WebKit2.WebView(user_content_manager=manager)
    window = Gtk.Window()
    window.set_default_size(400, 300)
    window.add(view)
    window.show_all()
    view.connect("load-changed", loaded)
    view.load_html("<!doctype html><title>Plugin runtime smoke test</title>", "http://localhost/")
    GLib.timeout_add_seconds(30, lambda: (print('{"ok":false,"error":"WebKit plugin test timed out"}', flush=True), Gtk.main_quit(), False)[-1])
    Gtk.main()
finally:
    server.terminate()
    server.wait(timeout=5)
raise SystemExit(status)
