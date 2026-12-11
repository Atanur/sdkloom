# sdkloom Python kit: the transport that sends requests.
from __future__ import absolute_import, division, unicode_literals

import socket
import ssl

from .compat import PY2, TYPE_CHECKING, HTTPError, HTTPException, Record, URLError, raise_from, request, to_text, urlsplit
from .errors import TransportError
from .http import HttpResponse

try:  # type names for type checkers; Python 2.7 has no typing module
    from typing import Any, Callable, Iterator, Optional  # noqa: F401

    from .http import HttpRequest  # noqa: F401
except ImportError:  # pragma: no cover
    pass

# @block       transport.urllib
# @summary     The default transport, built on urllib (urllib2 on Python 2.7) with timeouts, an optional proxy and an optional TLS context. Non-2xx responses are returned, not raised. A streamed request body (StreamBody) is sent with chunked transfer encoding as it is read (Python 2.7's urllib2 cannot, so there it is collected first); a successful response's body is handed over as it arrives, in pieces of at most 64 KiB, when the caller asks for a stream. Redirects are followed, but Authorization, Cookie and Proxy-Authorization are dropped when the redirect leaves the request's origin.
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
# @retrieved   2026-12-11
# @tests       tests/test_transport.py
# @requirement SDKL-HTTP-004
# @requirement SDKL-HTTP-014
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
    return isinstance(error, socket.timeout) or (isinstance(error, URLError) and isinstance(error.reason, socket.timeout))


def _headers(message):
    # type: (Any) -> tuple
    if PY2:  # pragma: no cover - mimetools.Message keeps the raw lines
        return tuple((line.split(":", 1)[0].strip(), line.split(":", 1)[1].strip()) for line in message.headers if ":" in line)
    return tuple(message.items())


def _status(response):
    # type: (Any) -> int
    status = getattr(response, "status", None)  # Python 3; urllib2 responses only have getcode()
    return status if status is not None else response.getcode()


def _origin(url):
    # type: (str) -> tuple
    parts = urlsplit(url)
    scheme = (parts.scheme or "").lower()
    host = (parts.hostname or "").lower()
    try:
        port = parts.port
    except ValueError:  # pragma: no cover - malformed URL; urllib reports it
        return (scheme, host, None)
    if port is None:
        port = 443 if scheme == "https" else 80
    return (scheme, host, port)


def _drop_header(value, name):
    # type: (object, str) -> None
    """Removes a header from a urllib request on Python 2.7 and 3; urllib capitalizes keys when adding them."""
    key = name.capitalize()
    for headers in (getattr(value, "headers", None), getattr(value, "unredirected_hdrs", None)):
        if headers is not None and key in headers:
            del headers[key]


class _SensitiveRedirectHandler(request.HTTPRedirectHandler):
    """Follows redirects, but never carries credentials from one origin to another (Fetch does the same)."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        redirected = request.HTTPRedirectHandler.redirect_request(self, req, fp, code, msg, headers, newurl)
        if redirected is None:
            return None
        if _origin(req.get_full_url()) != _origin(newurl):
            for name in ("Authorization", "Cookie", "Proxy-Authorization"):
                _drop_header(redirected, name)
        return redirected


class UrllibTransport(object):
    """Sends requests with the standard library. Safe to share between threads."""

    def __init__(self, proxy=None, ssl_context=None):
        # type: (Optional[str], Optional[ssl.SSLContext]) -> None
        if not hasattr(ssl, "create_default_context"):  # pragma: no cover - Python 2.7.8 and older
            raise RuntimeError("the default transport needs Python 2.7.9 or later for TLS 1.2, SNI and certificate checks")
        handlers = [request.HTTPSHandler(context=ssl_context or ssl.create_default_context()), _SensitiveRedirectHandler()]
        handlers.append(request.ProxyHandler({"http": proxy, "https": proxy} if proxy is not None else {}))
        self._opener = request.build_opener(*handlers)

    def __call__(self, http_request, options):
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
            raise_from(TransportError("timeout" if _is_timeout(error) else "network", error), error)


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
