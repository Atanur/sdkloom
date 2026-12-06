# @requirement SDKL-HTTP-004
from __future__ import absolute_import, division, unicode_literals

import socket
import ssl
import threading
import time
import unittest

import support  # noqa: E402,F401 - puts the kit on the path
from support import BaseHTTPRequestHandler, ThreadingHTTPServer  # noqa: E402

from sdkloom_runtime.compat import request  # noqa: E402
from sdkloom_runtime.errors import TransportError  # noqa: E402
from sdkloom_runtime.http import HttpRequest  # noqa: E402
from sdkloom_runtime.transport import SendOptions, UrllibTransport, _SensitiveRedirectHandler  # noqa: E402


RELEASE = threading.Event()


class Handler(BaseHTTPRequestHandler):
    def do_POST(self):
        body = self.rfile.read(int(self.headers.get("content-length") or 0))
        self.send_response(201)
        self.send_header("x-echo", self.headers.get("x-test", ""))
        self.send_header("x-method", self.command)
        self.end_headers()
        self.wfile.write(b"got:" + body)

    def do_GET(self):
        if self.path == "/hang-up":
            self.close_connection = True
            self.wfile.flush()
            self.connection.shutdown(socket.SHUT_RDWR)
            return
        if self.path == "/slow":
            time.sleep(0.5)
        if self.path == "/events":
            # HTTP/1.0 style: no length, the body ends when the connection closes.
            self.send_response(200)
            self.send_header("content-type", "text/event-stream")
            self.end_headers()
            self.wfile.write(b"data: one\n\n")
            self.wfile.flush()
            RELEASE.wait(30)
            self.wfile.write(b"data: two\n\n")
            self.close_connection = True
            return
        status, body = (404, b'{"message":"no"}') if self.path == "/missing" else (200, self.path.encode("utf-8"))
        self.send_response(status)
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


class TransportTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        cls.base = "http://127.0.0.1:%d" % cls.server.server_address[1]
        thread = threading.Thread(target=cls.server.serve_forever)
        thread.daemon = True
        thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()

    def test_stream_hands_over_a_successful_body_as_it_arrives_and_still_reads_an_error_body(self):
        # The server holds the rest of the body back for 30 seconds. A transport that hands the body over as it arrives
        # gives the first line at once; one that waits for the whole body times out here, every time.
        response = UrllibTransport()(HttpRequest("GET", self.base + "/events"), SendOptions(timeout_ms=5000, stream=True))
        chunks = response.chunks()
        first = next(chunks)
        RELEASE.set()
        rest = b"".join(chunks)
        missing = UrllibTransport()(HttpRequest("GET", self.base + "/missing"), SendOptions(stream=True))

        # Python 3 hands over what has arrived; Python 2.7 reads line by line.
        self.assertEqual((response.status, response.body), (200, b""))
        self.assertTrue(first.startswith(b"data: one\n"))
        self.assertTrue(len(first) < len(b"data: one\n\ndata: two\n\n"), first)
        self.assertEqual(first + rest, b"data: one\n\ndata: two\n\n")
        self.assertEqual((missing.status, missing.json()), (404, {"message": "no"}))

    def test_sends_method_headers_and_body(self):
        request = HttpRequest("POST", self.base + "/echo", (("x-test", "1"),), b"hi")
        response = UrllibTransport()(request, SendOptions())

        self.assertEqual(response.status, 201)
        self.assertEqual(response.header("x-echo"), "1")
        self.assertEqual(response.header("x-method"), "POST")
        self.assertEqual(response.text(), "got:hi")

    def test_an_error_status_is_a_response_not_a_failure(self):
        response = UrllibTransport()(HttpRequest("GET", self.base + "/missing"), SendOptions())

        self.assertEqual(response.status, 404)
        self.assertEqual(response.json(), {"message": "no"})

    def test_redirects_keep_credentials_on_the_same_origin_and_drop_them_across_origins(self):
        handler = _SensitiveRedirectHandler()
        original = request.Request("http://a.example/start", headers={"Authorization": "Bearer secret", "Cookie": "session=1"})

        same = handler.redirect_request(original, None, 302, "Found", {}, "http://a.example/next")
        other = handler.redirect_request(original, None, 302, "Found", {}, "http://b.example/next")

        self.assertEqual(same.get_header("Authorization"), "Bearer secret")
        self.assertEqual(same.get_header("Cookie"), "session=1")
        self.assertIsNone(other.get_header("Authorization"))
        self.assertIsNone(other.get_header("Cookie"))

    def test_reports_a_timeout(self):
        with self.assertRaises(TransportError) as caught:
            UrllibTransport()(HttpRequest("GET", self.base + "/slow"), SendOptions(timeout_ms=50))
        self.assertEqual(caught.exception.reason, "timeout")

    def test_a_server_that_hangs_up_is_a_network_failure(self):
        with self.assertRaises(TransportError) as caught:
            UrllibTransport()(HttpRequest("GET", self.base + "/hang-up"), SendOptions())
        self.assertEqual(caught.exception.reason, "network")

    def test_reports_a_network_failure(self):
        with self.assertRaises(TransportError) as caught:
            UrllibTransport()(HttpRequest("GET", "http://127.0.0.1:1/"), SendOptions())
        self.assertEqual(caught.exception.reason, "network")

    def test_routes_requests_through_a_proxy(self):
        transport = UrllibTransport(proxy=self.base, ssl_context=ssl.create_default_context())
        response = transport(HttpRequest("GET", "http://api.example.invalid/proxied"), SendOptions())

        self.assertEqual(response.text(), "http://api.example.invalid/proxied")


if __name__ == "__main__":
    unittest.main()
