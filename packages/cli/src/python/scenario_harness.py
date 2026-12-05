"""Runs sdkloom scenarios against a generated Python SDK. Standard library only.

Reads a plan as JSON on stdin and prints one observation per scenario as JSON on stdout:
what the local server received and what the client call returned or raised.
"""

import importlib
import json
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


def _serve(respond):
    seen = {}

    class Handler(BaseHTTPRequestHandler):
        def _handle(self):
            length = int(self.headers.get("content-length") or 0)
            body = self.rfile.read(length) if length else b""
            seen["received"] = {
                "method": self.command,
                "url": self.path,
                "headers": {name.lower(): value for name, value in self.headers.items()},
                "body": body.decode("utf-8", "replace"),
            }
            payload = b"" if respond.get("json") is None else json.dumps(respond["json"]).encode("utf-8")
            self.send_response(respond["status"])
            if respond.get("json") is not None:
                self.send_header("content-type", "application/json")
            for name, value in (respond.get("headers") or {}).items():
                self.send_header(name, value)
            self.send_header("content-length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

        do_GET = do_POST = do_PUT = do_PATCH = do_DELETE = do_HEAD = _handle

        def log_message(self, *args):
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, seen


def _resolve(module, path):
    value = module
    for name in path:
        value = getattr(value, name)
    return value


def _observe(sdk, models, plain, case):
    server, seen = _serve(case["respond"])
    try:
        base_url = "http://127.0.0.1:%d" % server.server_address[1]
        try:
            client = getattr(sdk, case["client"])(base_url=base_url, timeout_ms=case["timeout_ms"], **case["config"])
            positional = list(case["positional"])
            body = case.get("body")
            if body is not None:
                positional.append(_resolve(models, body["decode"])(body["value"]) if body["decode"] else body["value"])
            value = getattr(client, case["method"])(*positional, **case["keywords"])
            outcome = {"ok": True, "value": plain(value)}
        except Exception as error:  # noqa: BLE001 - one scenario's failure must not stop the others
            outcome = {"ok": False, "error": getattr(error, "name", None) or type(error).__name__, "message": str(error)}
    finally:
        server.shutdown()
        server.server_close()
    observation = {"id": case["id"], "outcome": outcome}
    if "received" in seen:
        observation["received"] = seen["received"]
    return observation


def main():
    plan = json.load(sys.stdin)
    sys.path.insert(0, plan["sdk"])
    sdk = importlib.import_module(plan["module"])
    models = importlib.import_module(plan["module"] + ".models")
    plain = importlib.import_module(plan["module"] + "._runtime.models").to_plain
    json.dump([_observe(sdk, models, plain, case) for case in plan["scenarios"]], sys.stdout, default=str)


if __name__ == "__main__":
    main()
