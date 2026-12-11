# Stream bodies and stream results go through the default transport and the client without being held in memory.
# @requirement SDKL-HTTP-014
from __future__ import absolute_import, division, unicode_literals

import hashlib
import threading
import unittest

import support  # noqa: E402,F401 - puts the kit on the path
from support import BaseHTTPRequestHandler, ThreadingHTTPServer  # noqa: E402

from sdkloom_runtime.client import ClientRuntime, OperationSpec, call_operation  # noqa: E402
from sdkloom_runtime.compat import PY2  # noqa: E402
from sdkloom_runtime.context import State, SystemClock  # noqa: E402
from sdkloom_runtime.http import HttpRequest, StreamBody, StreamConsumedError  # noqa: E402
from sdkloom_runtime.transport import SendOptions, UrllibTransport  # noqa: E402

try:
    import tracemalloc
except ImportError:  # Python 2.7
    tracemalloc = None

CHUNK = 64 * 1024
LARGE = 64 * 1024 * 1024
# What the large transfers may allocate at their peak: a few chunks, never the payload.
PEAK_LIMIT = 8 * 1024 * 1024
WAIT = 10

UPLOAD = OperationSpec(name="upload", method="POST", path="/upload", body="stream", result="json")
DOWNLOAD = OperationSpec(name="download", method="GET", path="/download", result="stream")
LARGE_DOWNLOAD = OperationSpec(name="largeDownload", method="GET", path="/large", result="stream")


def piece(index):
    """The index-th 64 KiB piece of a payload: made when needed, never kept."""
    return (b"%08d" % index) * (CHUNK // 8)


class Received(object):
    first = threading.Event()
    release = threading.Event()


def read_chunked(source, on_chunk):
    """Reads a chunked request body, handing each chunk over as it arrives; returns the byte count and the SHA-256."""
    digest = hashlib.sha256()
    total = 0
    while True:
        size = int(source.readline().split(b";")[0].strip(), 16)
        if size == 0:
            source.readline()
            return total, digest.hexdigest()
        data = source.read(size)
        source.readline()
        total += len(data)
        digest.update(data)
        on_chunk()


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def do_POST(self):
        chunked = "chunked" in (self.headers.get("transfer-encoding") or "").lower()
        if chunked:
            total, digest = read_chunked(self.rfile, Received.first.set)
        else:
            data = self.rfile.read(int(self.headers.get("content-length") or 0))
            total, digest = len(data), hashlib.sha256(data).hexdigest()
        payload = ('{"chunked": %s, "length": %d, "sha256": "%s"}' % ("true" if chunked else "false", total, digest)).encode("utf-8")
        self.send_response(200)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def do_GET(self):
        self.send_response(200)
        self.send_header("content-type", "application/octet-stream")
        self.send_header("transfer-encoding", "chunked")
        self.end_headers()
        if self.path == "/download":
            self._chunk(piece(0))
            # The rest is held back until the caller has read the first piece: a client that collects the body first
            # never gets it, and the test fails on its timeout.
            Received.release.wait(WAIT)
            self._chunk(piece(1))
        else:
            for index in range(LARGE // CHUNK):
                self._chunk(piece(index))
        self.wfile.write(b"0\r\n\r\n")

    def _chunk(self, data):
        self.wfile.write(("%x\r\n" % len(data)).encode("ascii") + data + b"\r\n")
        self.wfile.flush()

    def log_message(self, *args):
        pass


def large_payload():
    for index in range(LARGE // CHUNK):
        yield piece(index)


def expected_digest():
    digest = hashlib.sha256()
    for chunk in large_payload():
        digest.update(chunk)
    return digest.hexdigest()


class StreamingTests(unittest.TestCase):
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

    def setUp(self):
        Received.first.clear()
        Received.release.clear()

    def runtime(self):
        clock = SystemClock()
        return ClientRuntime(base_url=self.base, transport=UrllibTransport(), clock=clock, state=State(clock), timeout_ms=30000)

    @unittest.skipIf(PY2, "urllib2 cannot send a body chunk by chunk; Python 2.7 collects it first")
    def test_an_upload_is_sent_as_it_is_read(self):
        seen_before_last = []

        def body():
            yield piece(0)
            # The server has the first piece before the last one is made: nothing collected the body first.
            seen_before_last.append(Received.first.wait(WAIT))
            yield piece(1)

        result = call_operation(self.runtime(), UPLOAD, {"body": body()}).data

        self.assertEqual(seen_before_last, [True])
        self.assertTrue(result["chunked"])
        self.assertEqual(result["length"], 2 * CHUNK)

    def test_a_stream_result_is_handed_over_as_it_arrives(self):
        chunks = call_operation(self.runtime(), DOWNLOAD, {}).data

        first = b""
        while len(first) < CHUNK:
            first += next(chunks)
        Received.release.set()
        rest = b"".join(chunks)

        self.assertEqual(first, piece(0))
        self.assertEqual(rest, piece(1))

    def test_a_streamed_body_cannot_be_sent_twice(self):
        transport = UrllibTransport()
        request = HttpRequest("POST", self.base + "/upload", (), StreamBody(iter([b"once"])))

        self.assertEqual(transport(request, SendOptions()).status, 200)
        self.assertRaises(StreamConsumedError, transport, request, SendOptions())

    @unittest.skipIf(tracemalloc is None, "measures memory with tracemalloc (Python 3)")
    def test_a_large_upload_and_download_stay_out_of_memory(self):
        expected = expected_digest()
        tracemalloc.start()
        try:
            uploaded = call_operation(self.runtime(), UPLOAD, {"body": large_payload()}).data
            digest = hashlib.sha256()
            total = 0
            for chunk in call_operation(self.runtime(), LARGE_DOWNLOAD, {}).data:
                self.assertLessEqual(len(chunk), CHUNK)
                total += len(chunk)
                digest.update(chunk)
            peak = tracemalloc.get_traced_memory()[1]
        finally:
            tracemalloc.stop()

        self.assertEqual((uploaded["length"], uploaded["sha256"]), (LARGE, expected))
        self.assertEqual((total, digest.hexdigest()), (LARGE, expected))
        self.assertLess(peak, PEAK_LIMIT)


if __name__ == "__main__":
    unittest.main()
