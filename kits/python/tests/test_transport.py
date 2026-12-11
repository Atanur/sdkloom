# @requirement SDKL-HTTP-004
# @requirement SDKL-HTTP-014
# @requirement SDKL-HTTP-015
# @requirement SDKL-LIFE-001
from __future__ import absolute_import, division, unicode_literals

import socket
import ssl
import threading
import time
import unittest

import support  # noqa: E402,F401 - puts the kit on the path
from support import BaseHTTPRequestHandler, ThreadingHTTPServer  # noqa: E402

from sdkloom_runtime.errors import TransportError  # noqa: E402
from sdkloom_runtime.http import HttpRequest  # noqa: E402
from sdkloom_runtime.transport import SendOptions, UrllibTransport  # noqa: E402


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
        if self.path.endswith("/moved"):
            self.send_response(302)
            self.send_header("location", "/elsewhere")
            self.end_headers()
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

    def test_a_redirect_is_a_response_not_followed(self):
        response = UrllibTransport()(HttpRequest("GET", self.base + "/moved"), SendOptions())
        proxied = UrllibTransport(proxy=self.base)(HttpRequest("GET", "http://api.example.invalid/moved"), SendOptions())

        self.assertEqual((response.status, response.header("location")), (302, "/elsewhere"))
        self.assertEqual((proxied.status, proxied.header("location")), (302, "/elsewhere"))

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


class KeepAliveHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    connections = set()

    def do_GET(self):
        KeepAliveHandler.connections.add(self.client_address)
        if self.path == "/chunked":
            self.send_response(200)
            self.send_header("transfer-encoding", "chunked")
            self.end_headers()
            self.wfile.write(b"3\r\nabc\r\n3\r\ndef\r\n0\r\n\r\n")
            return
        if self.path == "/truncated":
            self.send_response(200)
            self.send_header("content-length", "40")
            self.end_headers()
            self.wfile.write(b"short")
            self.close_connection = True
            return
        if self.path == "/close":
            self.send_response(200)
            self.send_header("content-length", "2")
            self.send_header("connection", "close")
            self.end_headers()
            self.wfile.write(b"ok")
            return
        body = self.path.encode("utf-8")
        self.send_response(200)
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


class KeepAliveTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), KeepAliveHandler)
        cls.base = "http://127.0.0.1:%d" % cls.server.server_address[1]
        thread = threading.Thread(target=cls.server.serve_forever)
        thread.daemon = True
        thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()

    def setUp(self):
        KeepAliveHandler.connections.clear()

    def test_requests_one_after_another_reuse_a_connection(self):
        transport = UrllibTransport()
        bodies = [transport(HttpRequest("GET", self.base + "/" + name), SendOptions()).text() for name in ("a", "b", "c")]
        transport.close()

        self.assertEqual(bodies, ["/a", "/b", "/c"])
        self.assertEqual(len(KeepAliveHandler.connections), 1)

    def test_close_releases_the_connection_and_the_transport_opens_a_new_one_after_it(self):
        transport = UrllibTransport()
        transport(HttpRequest("GET", self.base + "/a"), SendOptions())
        transport.close()
        transport(HttpRequest("GET", self.base + "/b"), SendOptions())
        transport.close()

        self.assertEqual(len(KeepAliveHandler.connections), 2)

    def test_threads_use_connections_of_their_own_and_close_reaches_them(self):
        transport = UrllibTransport()
        found = []
        release = threading.Event()

        def work():
            found.append(transport(HttpRequest("GET", self.base + "/t"), SendOptions()).text())
            release.wait(10)

        threads = [threading.Thread(target=work) for _ in range(3)]
        for thread in threads:
            thread.start()
        while len(found) < 3:
            time.sleep(0.01)
        pooled = [connection for holder in list(transport._holders) for connection in holder.by_origin.values()]
        transport.close()
        remaining = [connection for holder in list(transport._holders) for connection in holder.by_origin.values()]
        release.set()
        for thread in threads:
            thread.join()

        self.assertEqual(found, ["/t"] * 3)
        self.assertEqual((len(pooled), len(remaining)), (3, 0))

    def test_a_connection_the_server_closes_is_not_kept(self):
        transport = UrllibTransport()
        transport(HttpRequest("GET", self.base + "/close"), SendOptions())
        transport(HttpRequest("GET", self.base + "/after"), SendOptions())
        transport.close()

        self.assertEqual(len(KeepAliveHandler.connections), 2)

    def test_a_connection_that_went_stale_is_replaced_for_a_repeatable_request(self):
        transport = UrllibTransport()
        transport(HttpRequest("GET", self.base + "/a"), SendOptions())
        for holder in list(transport._holders):
            for connection in holder.by_origin.values():
                connection.sock.close()  # as if the server had hung up while the connection was idle
        response = transport(HttpRequest("GET", self.base + "/b"), SendOptions())
        transport.close()

        self.assertEqual(response.text(), "/b")

    def test_a_chunked_body_is_read_whole(self):
        transport = UrllibTransport()
        self.assertEqual(transport(HttpRequest("GET", self.base + "/chunked"), SendOptions()).body, b"abcdef")
        transport.close()

    def test_a_body_shorter_than_its_length_is_a_network_failure(self):
        transport = UrllibTransport()
        with self.assertRaises(TransportError) as caught:
            transport(HttpRequest("GET", self.base + "/truncated"), SendOptions())
        transport.close()

        self.assertEqual(caught.exception.reason, "network")
        self.assertTrue(caught.exception.retryable)


if __name__ == "__main__":
    unittest.main()
