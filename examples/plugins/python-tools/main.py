"""A complete extension backend; stdout contains only JSON-RPC messages."""
import json
import sys

sequence = 0


def send(message):
    print(json.dumps(message, ensure_ascii=False), flush=True)


def call(method, *params):
    global sequence
    sequence += 1
    request_id = f"python-{sequence}"
    send({"jsonrpc": "2.0", "id": request_id, "method": method, "params": params})
    for line in sys.stdin:
        reply = json.loads(line)
        if reply.get("id") != request_id:
            raise RuntimeError("Unexpected response")
        if "error" in reply:
            raise RuntimeError(reply["error"]["message"])
        return reply.get("result")
    raise RuntimeError("Editor disconnected")


for line in sys.stdin:
    message = json.loads(line)
    try:
        if message["method"] == "activate":
            call("commands.registerCommand", "example.python-tools.inspect")
            result = None
        elif message["method"] == "command":
            editor = call("window.activeTextEditor")
            result = len(editor["text"]) if editor else 0
            call("window.showInformationMessage", f"Python 统计：{result} 个字符")
        else:
            raise RuntimeError("Unknown method")
        send({"jsonrpc": "2.0", "id": message["id"], "result": result})
    except Exception as error:
        send({"jsonrpc": "2.0", "id": message["id"], "error": {"code": -32000, "message": str(error)}})
