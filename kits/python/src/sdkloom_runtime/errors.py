# sdkloom Python kit: errors.
from __future__ import absolute_import, division, unicode_literals

from .compat import TYPE_CHECKING, text_type

try:  # type names for type checkers; Python 2.7 has no typing module
    from typing import Any, Callable, Optional  # noqa: F401

    from .http import HttpResponse  # noqa: F401
except ImportError:  # pragma: no cover
    pass

# @block       errors.api_error
# @summary     The error for a non-2xx response; carries status, decoded body and request id, and marks 429 and 5xx as retryable.
# @versions    >=2.7
# @source      [1] https://www.rfc-editor.org/rfc/rfc9110#section-15.5
# @quote       [1] "The 4xx (Client Error) class of status code indicates that the client seems to have erred."
# @source      [2] https://www.rfc-editor.org/rfc/rfc9110#section-15.6
# @quote       [2] "The 5xx (Server Error) class of status code indicates that the server is aware that it has erred or is incapable of performing the requested method."
# @retrieved   2026-12-05
# @tests       tests/test_client.py
# @requirement SDKL-ERR-001
_TOO_MANY_REQUESTS = 429
_FIRST_SERVER_ERROR = 500


class ApiError(Exception):
    def __init__(self, status, body, response, name="ApiError"):
        # type: (int, Any, HttpResponse, str) -> None
        super(ApiError, self).__init__(name + ": HTTP " + text_type(status))
        self.name = name
        self.status = status
        self.body = body
        self.response = response
        self.request_id = response.header("x-request-id")  # type: Optional[str]

    @property
    def retryable(self):
        # type: () -> bool
        """True for 429 and 5xx: sending the same request again may succeed."""
        return self.status == _TOO_MANY_REQUESTS or self.status >= _FIRST_SERVER_ERROR


if TYPE_CHECKING:
    ErrorFactory = Callable[[int, Any, HttpResponse], ApiError]
else:
    try:
        ErrorFactory = Callable[[int, Any, HttpResponse], ApiError]
    except NameError:  # pragma: no cover - Python 2.7
        ErrorFactory = object
# @end

# @block       errors.transport_error
# @summary     The error for a request that got no HTTP response: a network failure or a timeout.
# @versions    >=2.7
# @source      [1] https://docs.python.org/3/library/urllib.request.html#urllib.request.urlopen
# @quote       [1] "Open url, which can be either a string containing a valid, properly encoded URL, or a Request object."
# @retrieved   2026-12-05
# @tests       tests/test_transport.py
# @requirement SDKL-HTTP-004
class TransportError(Exception):
    def __init__(self, reason, cause=None):
        # type: (str, Optional[BaseException]) -> None
        super(TransportError, self).__init__("request failed: " + reason)
        self.name = "TransportError"
        self.reason = reason
        self.__cause__ = cause
# @end
