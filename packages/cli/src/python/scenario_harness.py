"""Runs sdkloom scenarios against a generated Python SDK. Standard library only; Python 2.7 and 3.

Reads a plan as JSON on stdin and prints one observation per scenario as JSON on stdout:
what the local server received and what the client call returned or raised.
"""

from __future__ import absolute_import, division, unicode_literals

import importlib
import json
import os
import re
import sys
import threading
import time

try:
    from http.server import BaseHTTPRequestHandler, HTTPServer
    from socketserver import ThreadingMixIn
except ImportError:  # Python 2.7
    from BaseHTTPServer import BaseHTTPRequestHandler, HTTPServer
    from SocketServer import ThreadingMixIn

try:
    text = unicode  # noqa: F821 - Python 2.7, where str is bytes
except NameError:
    text = str


class ThreadingHTTPServer(ThreadingMixIn, HTTPServer):
    daemon_threads = True


def _read_body(source, headers):
    """The request body: Content-Length bytes, or the chunks of a chunked body (a streamed upload) put together."""
    if "chunked" in (headers.get("transfer-encoding") or "").lower():
        body = b""
        while True:
            size = int(source.readline().split(b";")[0].strip() or b"0", 16)
            if size == 0:
                while source.readline() not in (b"\r\n", b"\n", b""):
                    pass
                return body
            body += source.read(size)
            source.readline()
    length = int(headers.get("content-length") or 0)
    return source.read(length) if length else b""


def _serve(answers):
    """Answers requests in order (the last answer repeats) and records every request."""
    seen = []

    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"  # keep-alive, which the default transport reuses; chunked bodies need it too

        def _handle(self):
            body = _read_body(self.rfile, self.headers)
            respond = answers[min(len(seen), len(answers) - 1)]
            seen.append({
                "method": self.command,
                "url": self.path,
                "headers": {name.lower(): value for name, value in self.headers.items()},
                "body": body.decode("utf-8", "replace"),
            })
            if respond.get("text") is not None:
                payload = respond["text"].encode("utf-8")
            else:
                payload = b"" if respond.get("json") is None else json.dumps(respond["json"]).encode("utf-8")
            if respond.get("delayMs"):
                time.sleep(respond["delayMs"] / 1000.0)
            self.send_response(respond["status"])
            if respond.get("json") is not None:
                self.send_header("content-type", "application/json")
            for name, value in (respond.get("headers") or {}).items():
                self.send_header(name, value)
            if respond.get("chunked"):
                self.send_header("transfer-encoding", "chunked")
                self.end_headers()
                half = len(payload) // 2
                for piece in (payload[:half], payload[half:]):
                    if piece:
                        self.wfile.write(("%x\r\n" % len(piece)).encode("ascii") + piece + b"\r\n")
                self.wfile.write(b"0\r\n\r\n")
                return
            # truncate: announce 16 bytes more than are sent, then hang up.
            self.send_header("content-length", str(len(payload) + (16 if respond.get("truncate") else 0)))
            self.end_headers()
            self.wfile.write(payload)
            if respond.get("truncate"):
                self.wfile.flush()
                self.close_connection = True

        do_GET = do_POST = do_PUT = do_PATCH = do_DELETE = do_HEAD = do_OPTIONS = _handle

        def log_message(self, *args):
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, args=(0.01,))  # a short poll: shutdown() waits for it
    thread.daemon = True
    thread.start()
    return server, seen


def _snake(name):
    return re.sub(r"([A-Z])", lambda match: "_" + match.group(1).lower(), name)


def _settings(module, config):
    """The client's keyword arguments from a scenario's config: retry (camelCase policy fields) becomes a RetryPolicy."""
    settings = dict(config)
    if isinstance(settings.get("retry"), dict):
        policy = importlib.import_module(module + "._runtime.resilience").RetryPolicy
        settings["retry"] = policy(**{_snake(name): value for name, value in settings["retry"].items()})
    return settings


def _resolve(module, path):
    value = module
    for name in path:
        value = getattr(value, name)
    return value


def _webhook(sdk, plain, case):
    """A webhook case: verify and read the body with the SDK's verify_<name>_webhook."""
    hook = case["webhook"]
    try:
        value = getattr(sdk, hook["verify"])(hook["body"].encode("utf-8"), hook["headers"], hook["secret"], hook["now"])
        outcome = {"ok": True, "value": plain(value)}
    except Exception as error:  # noqa: BLE001 - one scenario's failure must not stop the others
        outcome = {"ok": False, "error": getattr(error, "name", None) or type(error).__name__, "message": text(error)}
    return {"id": case["id"], "outcome": outcome}


def _logic(sdk, plain, case):
    """A logic case: call the SDK's logic function; any failure is reported as Error, as in every language."""
    logic = case["logic"]
    try:
        outcome = {"ok": True, "value": plain(getattr(sdk, logic["name"])(**logic["args"]))}
    except Exception as error:  # noqa: BLE001 - one scenario's failure must not stop the others
        outcome = {"ok": False, "error": "Error", "message": text(error)}
    return {"id": case["id"], "outcome": outcome}


def _observe(sdk, models, plain, case, module):
    if "webhook" in case:
        return _webhook(sdk, plain, case)
    if "logic" in case:
        return _logic(sdk, plain, case)
    server, seen = _serve(case["answers"])
    try:
        base_url = "http://127.0.0.1:%d" % server.server_address[1]
        client = None
        try:
            client = getattr(sdk, case["client"])(base_url=base_url, timeout_ms=case["timeout_ms"], **_settings(module, case["config"]))
            positional = list(case["positional"])
            body = case.get("body")
            if body is not None:
                if body["decode"] == ["$multipart"]:
                    form = sdk.MultipartForm()
                    for part in body["value"]["parts"]:
                        if part.get("filename") is None:
                            form = form.field(part["name"], part["value"])
                        else:
                            form = form.file(part["name"], part["filename"], part.get("contentType"), part["value"].encode("utf-8"))
                    positional.append(form)
                else:
                    positional.append(_resolve(models, body["decode"])(body["value"]) if body["decode"] else body["value"])
            if case.get("async"):
                # The async client; its driver is a separate module because it needs Python 3.8 syntax.
                sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
                outcome = importlib.import_module("async_scenarios").call(client, case, positional, plain)
            elif case.get("events"):
                # Server-sent events: every event the stream delivers, with its data as JSON.
                events = getattr(client, case["method"])(*positional, **case["keywords"])
                outcome = {"ok": True, "value": [{"event": event.event, "id": event.id, "data": plain(event.data)} for event in events]}
            elif case.get("all"):
                # The operation's iterator over every page, e.g. list_payments_all.
                items = getattr(client, case["method"] + "_all")(*positional, **case["keywords"])
                outcome = {"ok": True, "value": [plain(item) for item in items]}
            else:
                method = case["method"] + ("_and_wait" if case.get("wait") else "")
                value = getattr(client, method)(*positional, **case["keywords"])
                outcome = {"ok": True, "value": plain(value)}
        except Exception as error:  # noqa: BLE001 - one scenario's failure must not stop the others
            outcome = {"ok": False, "error": getattr(error, "name", None) or type(error).__name__, "message": text(error)}
    finally:
        if client is not None:
            _close(client, case)
        server.shutdown()
        server.server_close()
    observation = {"id": case["id"], "outcome": outcome}
    if seen:
        observation["received"] = seen[0]
        observation["requests"] = list(seen)
    return observation


def _close(client, case):
    """Closes the client like a user would: aclose() for the async one, close() for the blocking one."""
    try:
        if case.get("async"):
            import asyncio  # Python 3.8 and later: only a plan with the async client gets here
            asyncio.run(client.aclose())
        else:
            client.close()
    except Exception:  # noqa: BLE001 - closing must not change what the scenario observed
        pass


def main():
    plan = json.load(sys.stdin)
    sys.path.insert(0, str(plan["sdk"]))
    sdk = importlib.import_module(str(plan["module"]))
    models = importlib.import_module(str(plan["module"] + ".models"))
    to_plain = importlib.import_module(str(plan["module"] + "._runtime.models")).to_plain

    def plain(value):
        # A bytes result is compared as UTF-8 text, like the other languages' harnesses do.
        if isinstance(value, (bytes, bytearray)) and not isinstance(value, str):
            return bytes(value).decode("utf-8", "replace")
        return to_plain(value)
    json.dump([_observe(sdk, models, plain, case, plan["module"]) for case in plan["scenarios"]], sys.stdout, default=text)


if __name__ == "__main__":
    main()
