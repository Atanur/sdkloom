# sdkloom Python kit: errors.
from __future__ import absolute_import, division, unicode_literals

from .compat import TYPE_CHECKING, text_type

try:  # type names for type checkers; Python 2.7 has no typing module
    from typing import Any, Callable, Optional  # noqa: F401

    from .http import HttpResponse  # noqa: F401
except ImportError:  # pragma: no cover
    pass

# @block       errors.api_error
# @summary     The error for a non-2xx response; carries status, decoded body and request id (x-request-id, request-id or x-amzn-requestid, also in its message), and marks 408, 429 and 5xx as retryable.
# @versions    >=2.7
# @source      [1] https://www.rfc-editor.org/rfc/rfc9110#section-15.5
# @quote       [1] "The 4xx (Client Error) class of status code indicates that the client seems to have erred."
# @source      [2] https://www.rfc-editor.org/rfc/rfc9110#section-15.6
# @quote       [2] "The 5xx (Server Error) class of status code indicates that the server is aware that it has erred or is incapable of performing the requested method."
# @retrieved   2026-12-05
# @tests       tests/test_client.py
# @requirement SDKL-ERR-001
# @requirement SDKL-ERR-002
# @requirement SDKL-ERR-004
_REQUEST_ID_HEADERS = ("x-request-id", "request-id", "x-amzn-requestid")
_REQUEST_TIMEOUT = 408
_TOO_MANY_REQUESTS = 429
_FIRST_SERVER_ERROR = 500


def request_id_of(response):
    # type: (HttpResponse) -> Optional[str]
    """The request id a response carries: x-request-id, request-id or x-amzn-requestid (first found, any letter case)."""
    for name in _REQUEST_ID_HEADERS:
        value = response.header(name)
        if value:
            return value
    return None


def is_retryable_status(status):
    # type: (int) -> bool
    """True for 408, 429 and every 5xx: the statuses a retry may turn into a success."""
    return status in (_REQUEST_TIMEOUT, _TOO_MANY_REQUESTS) or status >= _FIRST_SERVER_ERROR


class ApiError(Exception):
    def __init__(self, status, body, response, name="ApiError"):
        # type: (int, Any, HttpResponse, str) -> None
        request_id = request_id_of(response)
        super(ApiError, self).__init__(name + ": HTTP " + text_type(status) + (" (request id " + request_id + ")" if request_id else ""))
        self.name = name
        self.status = status
        self.body = body
        self.response = response
        self.request_id = request_id  # type: Optional[str]

    @property
    def retryable(self):
        # type: () -> bool
        """True for 408, 429 and 5xx: sending the same request again may succeed."""
        return is_retryable_status(self.status)


if TYPE_CHECKING:
    ErrorFactory = Callable[[int, Any, HttpResponse], ApiError]
else:
    try:
        ErrorFactory = Callable[[int, Any, HttpResponse], ApiError]
    except NameError:  # pragma: no cover - Python 2.7
        ErrorFactory = object
# @end

# @block       errors.transport_error
# @summary     The error for a request that got no HTTP response: a network failure, a timeout or a cancellation. Network failures and timeouts are retryable, a cancellation never is.
# @versions    >=2.7
# @source      [1] https://docs.python.org/3/library/urllib.request.html#urllib.request.urlopen
# @quote       [1] "Open url, which can be either a string containing a valid, properly encoded URL, or a Request object."
# @retrieved   2026-12-05
# @tests       tests/test_transport.py
# @tests       tests/test_resilience.py
# @requirement SDKL-HTTP-004
# @requirement SDKL-ERR-004
# @requirement SDKL-LIFE-002
class TransportError(Exception):
    def __init__(self, reason, cause=None):
        # type: (str, Optional[BaseException]) -> None
        super(TransportError, self).__init__("request failed: " + reason)
        self.name = "TransportError"
        self.reason = reason
        self.__cause__ = cause

    @property
    def retryable(self):
        # type: () -> bool
        """True for "network" and "timeout"; a "cancelled" call is never repeated."""
        return self.reason in ("network", "timeout")
# @end
