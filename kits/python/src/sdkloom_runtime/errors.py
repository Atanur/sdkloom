# sdkloom Python kit: errors.
from __future__ import annotations

from typing import Any, Callable, Optional

from .http import HttpResponse

# @block       errors.api_error
# @summary     The error for a non-2xx response; carries status, decoded body and request id, and marks 429 and 5xx as retryable.
# @versions    >=3.8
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
    def __init__(self, status: int, body: Any, response: HttpResponse, name: str = "ApiError") -> None:
        super().__init__(name + ": HTTP " + str(status))
        self.name = name
        self.status = status
        self.body = body
        self.response = response
        self.request_id: Optional[str] = response.header("x-request-id")

    @property
    def retryable(self) -> bool:
        """True for 429 and 5xx: sending the same request again may succeed."""
        return self.status == _TOO_MANY_REQUESTS or self.status >= _FIRST_SERVER_ERROR


ErrorFactory = Callable[[int, Any, HttpResponse], ApiError]
# @end

# @block       errors.transport_error
# @summary     The error for a request that got no HTTP response: a network failure or a timeout.
# @versions    >=3.8
# @source      [1] https://docs.python.org/3/library/urllib.request.html#urllib.request.urlopen
# @quote       [1] "Open url, which can be either a string containing a valid, properly encoded URL, or a Request object."
# @retrieved   2026-12-05
# @tests       tests/test_transport.py
# @requirement SDKL-HTTP-004
class TransportError(Exception):
    def __init__(self, reason: str, cause: Optional[BaseException] = None) -> None:
        super().__init__("request failed: " + reason)
        self.name = "TransportError"
        self.reason = reason
        self.__cause__ = cause
# @end
