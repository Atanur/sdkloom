# sdkloom Python kit: the transport that sends requests.
from __future__ import absolute_import, division, unicode_literals

import socket
import ssl
import threading
import weakref

from .compat import PY2, TYPE_CHECKING, HTTPConnection, HTTPError, HTTPException, HTTPSConnection, Record, URLError, raise_from, request, text_type, to_text, urlsplit
from .errors import TransportError
from .http import HttpResponse

try:  # type names for type checkers; Python 2.7 has no typing module
    from typing import Any, Callable, Iterator, Optional  # noqa: F401

    from .http import HttpRequest  # noqa: F401
except ImportError:  # pragma: no cover
    pass

# @block       transport.urllib
# @summary     The default transport: keeps one http.client connection per origin and thread and reuses it (keep-alive), dropping it on any error; close() releases them all. A proxy, a streamed request body (StreamBody, sent chunked as it is read; collected on Python 2.7) or a streamed response goes through urllib (urllib2 on Python 2.7) instead. Timeouts, an optional proxy and an optional TLS context. Non-2xx responses are returned, not raised, and redirects are never followed (the client does that): a 3xx is a response. A successful response's body is handed over as it arrives, in pieces of at most 64 KiB, when the caller asks for a stream.
# @versions    >=2.7
# @source      [1] https://docs.python.org/3/library/urllib.request.html#urllib.request.urlopen
# @quote       [1] "Open url, which can be either a string containing a valid, properly encoded URL, or a Request object."
# @source      [2] https://docs.python.org/3/library/urllib.request.html#urllib.request.ProxyHandler
# @quote       [2] "Cause requests to go through a proxy."
# @source      [3] https://docs.python.org/3/library/ssl.html#ssl.create_default_context
# @quote       [3] "Return a new SSLContext object with default settings for the given purpose."
# @source      [4] https://docs.python.org/2.7/library/urllib2.html
# @quote       [4] "Return a string indicating the HTTP request method."
# @source      [5] https://docs.python.org/3/library/http.client.html#http.client.HTTPConnection.request
# @quote       [5] "If body is specified, the specified data is sent after the headers are finished. It may be a str, a bytes-like object, an open file object, or an iterable of bytes."
# @source      [6] https://docs.python.org/3/library/http.client.html#http.client.HTTPConnection
# @quote       [6] "An HTTPConnection instance represents one transaction with an HTTP server."
# @source      [7] https://docs.python.org/3/library/threading.html#threading.local
# @quote       [7] "A class that represents thread-local data."
# @retrieved   2026-12-11
# @tests       tests/test_transport.py
# @requirement SDKL-HTTP-004
# @requirement SDKL-HTTP-014
# @requirement SDKL-HTTP-015
# @requirement SDKL-HTTP-016
# @requirement SDKL-LIFE-001
class SendOptions(Record):
    """timeout_ms: the time a request may take, or None for no limit; for a streamed response, the longest wait for the
    headers and then for each piece of the body. stream: hand a successful response's body over as it arrives."""

    _fields = ("timeout_ms", "stream")
    _defaults = {"timeout_ms": None, "stream": False}


if TYPE_CHECKING:
    Transport = Callable[[HttpRequest, SendOptions], HttpResponse]
else:
    try:
        Transport = Callable[[HttpRequest, SendOptions], HttpResponse]
    except NameError:  # pragma: no cover - Python 2.7
        Transport = object


def _is_timeout(error):
    # type: (BaseException) -> bool
    if isinstance(error, URLError) and not isinstance(error, HTTPError):
        error = error.reason
    return isinstance(error, socket.timeout) or (isinstance(error, ssl.SSLError) and "timed out" in text_type(error))


def _headers(message):
    # type: (Any) -> tuple
    if PY2:  # pragma: no cover - mimetools.Message keeps the raw lines
        return tuple((line.split(":", 1)[0].strip(), line.split(":", 1)[1].strip()) for line in message.headers if ":" in line)
    return tuple(message.items())


def _status(response):
    # type: (Any) -> int
    status = getattr(response, "status", None)  # Python 3; urllib2 responses only have getcode()
    return status if status is not None else response.getcode()


class _NoRedirectHandler(request.HTTPRedirectHandler):
    """Never follows a redirect: returning no new request makes urllib raise the 3xx as an HTTPError, which is a response here."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


_STALE = (HTTPException, socket.error)
_IDEMPOTENT = ("GET", "HEAD", "OPTIONS", "PUT", "DELETE", "TRACE")


def _failure(error):
    # type: (BaseException) -> TransportError
    return TransportError("timeout" if _is_timeout(error) else "network", error)


class _Connections(object):
    """The connections one thread holds, by origin."""

    def __init__(self):
        self.by_origin = {}  # type: dict


class UrllibTransport(object):
    """Sends requests with the standard library; one connection per origin and thread is kept for the next request.
    Safe to share between threads. Call close() to release the connections."""

    def __init__(self, proxy=None, ssl_context=None):
        # type: (Optional[str], Optional[ssl.SSLContext]) -> None
        if not hasattr(ssl, "create_default_context"):  # pragma: no cover - Python 2.7.8 and older
            raise RuntimeError("the default transport needs Python 2.7.9 or later for TLS 1.2, SNI and certificate checks")
        self._context = ssl_context or ssl.create_default_context()
        self._proxy = proxy
        handlers = [request.HTTPSHandler(context=self._context), _NoRedirectHandler()]
        handlers.append(request.ProxyHandler({"http": proxy, "https": proxy} if proxy is not None else {}))
        self._opener = request.build_opener(*handlers)
        self._local = threading.local()
        self._lock = threading.Lock()
        self._holders = weakref.WeakSet()  # every thread's connections, so that close() reaches them; a thread that ends takes its own with it

    def __call__(self, http_request, options):
        # type: (HttpRequest, SendOptions) -> HttpResponse
        streamed_body = http_request.body is not None and not isinstance(http_request.body, (bytes, bytearray))
        if self._proxy is None and not options.stream and not streamed_body:
            return self._pooled(http_request, options)
        return self._through_urllib(http_request, options)

    def close(self):
        # type: () -> None
        """Closes every pooled connection; the transport can still be used, it opens new ones."""
        with self._lock:
            holders = list(self._holders)
        for holder in holders:
            with self._lock:
                connections = list(holder.by_origin.values())
                holder.by_origin.clear()
            for connection in connections:
                connection.close()

    def _holder(self):
        # type: () -> _Connections
        holder = getattr(self._local, "holder", None)
        if holder is None:
            holder = self._local.holder = _Connections()
            with self._lock:
                self._holders.add(holder)
        return holder

    def _connection(self, origin, timeout):
        # type: (tuple, Optional[float]) -> tuple
        """The kept connection to the origin (taken out of the pool while it is in use) or a new one, and whether it was kept."""
        holder = self._holder()
        with self._lock:
            kept = holder.by_origin.pop(origin, None)
        if kept is not None:
            kept.timeout = timeout
            try:
                if kept.sock is not None:
                    kept.sock.settimeout(timeout)
                return kept, True
            except (socket.error, IOError, OSError):  # the socket is already dead: take a new connection
                kept.close()
        scheme, host, port = origin
        if scheme == "https":
            return HTTPSConnection(host, port, timeout=timeout, context=self._context), False
        return HTTPConnection(host, port, timeout=timeout), False

    def _keep(self, origin, connection):
        # type: (tuple, Any) -> None
        holder = self._holder()
        with self._lock:
            previous = holder.by_origin.get(origin)
            holder.by_origin[origin] = connection
        if previous is not None:
            previous.close()

    def _pooled(self, http_request, options):
        # type: (HttpRequest, SendOptions) -> HttpResponse
        parts = urlsplit(http_request.url)
        scheme = (parts.scheme or "").lower()
        if scheme not in ("http", "https") or not parts.hostname:
            raise TransportError("network", ValueError("not an http(s) URL: " + http_request.url))
        port = parts.port or (443 if scheme == "https" else 80)
        origin = (scheme, _native(parts.hostname), port)
        target = _native((parts.path or "/") + ("?" + parts.query if parts.query else ""))
        method = _native(http_request.method)
        headers = dict((_native(name), _native(value)) for name, value in http_request.headers)
        timeout = None if options.timeout_ms is None else options.timeout_ms / 1000
        for _ in range(2):
            connection, reused = self._connection(origin, timeout)
            try:
                connection.request(method, target, http_request.body, headers)
                raw = connection.getresponse()
            except _STALE as error:
                connection.close()
                # A kept connection the server has since closed fails before any answer: once, on a new one, for a method that may be repeated.
                if reused and not _is_timeout(error) and http_request.method.upper() in _IDEMPOTENT:
                    continue
                raise_from(_failure(error), error)
            except (IOError, OSError) as error:
                connection.close()
                raise_from(_failure(error), error)
            try:
                body = raw.read()
            except (HTTPException, socket.error, IOError, OSError) as error:
                connection.close()
                raise_from(_failure(error), error)
            result = HttpResponse(raw.status, tuple(raw.getheaders()), body)
            if raw.will_close:
                connection.close()
            else:
                self._keep(origin, connection)
            return result
        raise TransportError("network")  # pragma: no cover - the loop returns or raises

    def _through_urllib(self, http_request, options):
        # type: (HttpRequest, SendOptions) -> HttpResponse
        raw = request.Request(_native(http_request.url), data=_data(http_request.body), headers=dict((_native(name), _native(value)) for name, value in http_request.headers))
        method = _native(http_request.method)
        raw.get_method = lambda: method  # type: ignore[method-assign]
        timeout = None if options.timeout_ms is None else options.timeout_ms / 1000
        try:
            response = self._opener.open(raw, timeout=timeout)
            if options.stream:
                return HttpResponse(_status(response), _headers(response.info()), b"", stream=_chunks(response))
            try:
                return HttpResponse(_status(response), _headers(response.info()), response.read())
            finally:
                response.close()
        except HTTPError as error:
            try:
                return HttpResponse(error.code, _headers(error.info()), error.read())
            finally:
                error.close()
        # HTTPException: a connection closed before or during the response (BadStatusLine on 2.7, IncompleteRead).
        except (URLError, HTTPException, socket.error, IOError, OSError) as error:
            raise_from(_failure(error), error)


_CHUNK = 65536


def _data(body):
    # type: (Any) -> Any
    """The body as urllib takes it. On Python 3 an iterable of bytes without a Content-Length is sent with chunked
    transfer encoding, one chunk per item, as it is read; urllib2 on Python 2.7 takes only a string, so it is collected."""
    if body is None or isinstance(body, (bytes, bytearray)):
        return body
    return b"".join(bytes(chunk) for chunk in body) if PY2 else body


def _line(response):
    # type: (object) -> bytes
    """One line of a streamed body on Python 2.7. urllib2's file object reads through HTTPResponse.read(8192), which
    waits for 8192 bytes or the end of the body, so readline() would hand nothing over until the stream is closed.
    HTTPResponse.read(1) returns as soon as a byte arrives: read bytes from it until the line ends."""
    source = getattr(getattr(response, "fp", None), "_sock", None)
    if source is None or not hasattr(source, "read"):  # pragma: no cover - not the urllib2 response of Python 2.7
        return response.readline()  # type: ignore[attr-defined]
    line = b""
    while True:
        byte = source.read(1)
        if not byte:
            return line
        line += byte
        # A long line (a binary download) is handed over in pieces, so no more than one piece is held in memory.
        if byte == b"\n" or len(line) >= _CHUNK:
            return line


def _chunks(response):
    # type: (Any) -> Iterator[bytes]
    """The body as it arrives. read1 returns what is there instead of waiting for a full buffer; Python 2.7 reads lines."""
    read = getattr(response, "read1", None)
    try:
        while True:
            try:
                chunk = read(_CHUNK) if read is not None else _line(response)
            except (HTTPException, socket.error, IOError, OSError) as error:
                raise_from(TransportError("timeout" if _is_timeout(error) else "network", error), error)
            if not chunk:
                return
            yield chunk
    finally:
        response.close()


def _native(text):
    # type: (str) -> str
    """The str type urllib wants: bytes on Python 2.7, text on 3."""
    return to_text(text).encode("utf-8") if PY2 else text
# @end
