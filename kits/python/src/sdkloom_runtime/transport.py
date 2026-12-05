# sdkloom Python kit: the transport that sends requests.
from __future__ import annotations

import socket
import ssl
import urllib.error
import urllib.request
from dataclasses import dataclass
from typing import Callable, Optional

from .errors import TransportError
from .http import HttpRequest, HttpResponse

# @block       transport.urllib
# @summary     The default transport, built on urllib with timeouts, an optional proxy and an optional TLS context. Non-2xx responses are returned, not raised.
# @versions    >=3.8
# @source      [1] https://docs.python.org/3/library/urllib.request.html#urllib.request.urlopen
# @quote       [1] "Open url, which can be either a string containing a valid, properly encoded URL, or a Request object."
# @source      [2] https://docs.python.org/3/library/urllib.request.html#urllib.request.ProxyHandler
# @quote       [2] "Cause requests to go through a proxy."
# @source      [3] https://docs.python.org/3/library/ssl.html#ssl.create_default_context
# @quote       [3] "Return a new SSLContext object with default settings for the given purpose."
# @retrieved   2026-12-05
# @tests       tests/test_transport.py
# @requirement SDKL-HTTP-004
@dataclass(frozen=True)
class SendOptions:
    timeout_ms: Optional[int] = None


Transport = Callable[[HttpRequest, SendOptions], HttpResponse]


def _is_timeout(error: BaseException) -> bool:
    return isinstance(error, socket.timeout) or (isinstance(error, urllib.error.URLError) and isinstance(error.reason, socket.timeout))


class UrllibTransport:
    """Sends requests with the standard library. Safe to share between threads."""

    def __init__(self, proxy: Optional[str] = None, ssl_context: Optional[ssl.SSLContext] = None) -> None:
        handlers = [urllib.request.HTTPSHandler(context=ssl_context or ssl.create_default_context())]
        handlers.append(urllib.request.ProxyHandler({"http": proxy, "https": proxy} if proxy is not None else {}))
        self._opener = urllib.request.build_opener(*handlers)

    def __call__(self, request: HttpRequest, options: SendOptions) -> HttpResponse:
        raw = urllib.request.Request(request.url, data=request.body, method=request.method, headers=dict(request.headers))
        timeout = None if options.timeout_ms is None else options.timeout_ms / 1000
        try:
            with self._opener.open(raw, timeout=timeout) as response:
                return HttpResponse(response.status, tuple(response.headers.items()), response.read())
        except urllib.error.HTTPError as error:
            return HttpResponse(error.code, tuple(error.headers.items()), error.read())
        except (urllib.error.URLError, OSError) as error:
            raise TransportError("timeout" if _is_timeout(error) else "network", error) from error
# @end
