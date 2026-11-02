"""Native WebKitGTK clicks against the fixture printed by test:focus-browser.

Usage: /usr/bin/python3 scripts/test-focus-webkit.py /tmp/infinite-pagination-.../test.html
Requires PyGObject, GTK 3, WebKit2GTK 4.1 and Broadway.
"""
import json
import os
from pathlib import Path
import subprocess
import sys
import time

fixture = Path(sys.argv[1]).resolve()
sys.argv = sys.argv[:1]
os.environ.update(GDK_BACKEND="broadway", BROADWAY_DISPLAY=":29", WEBKIT_DISABLE_COMPOSITING_MODE="1")
server = subprocess.Popen(["broadwayd", ":29", "--port=18029"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(0.5)
if server.poll() is not None:
    raise RuntimeError("Broadway display :29 is unavailable")
status = 1
try:
    import gi
    gi.require_version("Gtk", "3.0")
    gi.require_version("WebKit2", "4.1")
    from gi.repository import Gtk, WebKit2, Gdk, GLib
    # Broadway has no physical monitor to supply a sane font DPI.
    Gtk.Settings.get_default().set_property("gtk-xft-dpi", 96 * 1024)
    Gdk.Screen.get_default().set_resolution(96)

    def evaluate(script):
        def finished(view, result, unused):
            try:
                view.evaluate_javascript_finish(result)
            except Exception as error:
                print(error, flush=True)
                Gtk.main_quit()
        view.evaluate_javascript(script, -1, None, None, None, finished, None)

    def message(manager, result):
        global status
        data = json.loads(result.get_js_value().to_string())
        if data["type"] == "click":
            for kind in [Gdk.EventType.BUTTON_PRESS, Gdk.EventType.BUTTON_RELEASE]:
                event = Gdk.Event.new(kind)
                event.window = view.get_window()
                event.device = Gdk.Display.get_default().get_default_seat().get_pointer()
                event.x, event.y = data["point"]["x"], data["point"]["y"]
                event.button = 1
                event.time = Gdk.CURRENT_TIME
                view.event(event)
            GLib.timeout_add(60, lambda: (evaluate("window.finishNativeClick()"), False)[1])
        elif data["type"] == "status":
            print(json.dumps(data), flush=True)
        else:
            print(json.dumps(data, ensure_ascii=False), flush=True)
            status = 0 if data["type"] == "done" else 1
            Gtk.main_quit()

    def loaded(view, event):
        if event != WebKit2.LoadEvent.FINISHED:
            return
        evaluate("""void (async () => {
          const send = value => window.webkit.messageHandlers.focus.postMessage(JSON.stringify(value));
          try {
            for (let i = 0; i < 1200 && !document.getElementById('result')?.textContent; i++) {
              if (i === 100) send({type:'status', pagination:document.querySelector('.infinite-pm-page')?.dataset.paginationState, visibility:document.visibilityState});
              await new Promise(r => setTimeout(r, 50));
            }
            const report = JSON.parse(document.getElementById('result').textContent);
            if (!report.ok) throw new Error(JSON.stringify(report));
            const before = window.focusSnapshot();
            let clicks = 0;
            for (const zoom of [0.5, 1, 1.5, 2]) {
              document.querySelector('.editor-surface').style.setProperty('--editor-zoom', zoom);
              window.dispatchEvent(new Event('infinite-editor-zoom'));
              for (const [fn, count, inNote] of [['focusPoint', 9, false], ['focusNotePoint', 20, true]]) {
                for (let index = 0; index < count; index++) {
                  const point = await window[fn](index);
                  if (point.blocked) throw new Error('Blocked hit: ' + JSON.stringify({zoom, point}));
                  await new Promise(resolve => { window.finishNativeClick = resolve; send({type:'click', point}); });
                  const snapshot = window.focusSnapshot();
                  if (!snapshot.focused || Math.abs(snapshot.selection - point.expected) > 1 || snapshot.inNote !== inNote) {
                    delete snapshot.markdown;
                    throw new Error('Wrong caret: ' + JSON.stringify({zoom, point, snapshot}));
                  }
                  clicks++;
                }
              }
            }
            const after = window.focusSnapshot();
            if (before.markdown !== after.markdown || before.metrics.started !== after.metrics.started) throw new Error('Clicks changed content or restarted pagination');
            send({type:'done', engine:'WebKitGTK', clicks, paginationJobs:after.metrics.started});
          } catch(error) { send({type:'error', error:String(error), stack:error.stack}); }
        })();""")

    manager = WebKit2.UserContentManager()
    manager.register_script_message_handler("focus")
    manager.connect("script-message-received::focus", message)
    view = WebKit2.WebView(user_content_manager=manager)
    window = Gtk.Window()
    window.set_default_size(1000, 1000)
    window.add(view)
    window.show_all()
    view.grab_focus()
    view.connect("load-changed", loaded)
    view.load_uri(fixture.as_uri())
    GLib.timeout_add_seconds(90, lambda: (print("WebKit focus test timed out", flush=True), Gtk.main_quit(), False)[-1])
    Gtk.main()
finally:
    server.terminate()
    server.wait(timeout=5)
raise SystemExit(status)
