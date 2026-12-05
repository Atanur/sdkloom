# sdkloom Python kit: test helpers shipped inside every generated SDK.
from __future__ import annotations

import json as _json
import re
from typing import Any, Callable, List, Optional, Sequence, Tuple
from urllib.parse import urlsplit

from .http import HttpRequest, HttpResponse
from .models import Decoder, encode_json
from .transport import SendOptions

# @block       testing.mock_transport
# @summary     A transport for tests: answers requests from routes registered by method and path template, records every call and fails requests no route answers.
# @versions    >=3.8
# @source      [1] https://docs.python.org/3/library/json.html#json.dumps
# @quote       [1] "Serialize obj to a JSON formatted str using this conversion table."
# @retrieved   2026-12-05
# @tests       tests/test_testing.py
# @requirement SDKL-MOCK-001
RequestPredicate = Callable[[HttpRequest], bool]
_NO_JSON = object()


class MockRoute:
    def __init__(self, transport: "MockTransport", method: str, template: str, predicate: Optional[RequestPredicate] = None) -> None:
        self.method = method
        self.template = template
        self._transport = transport
        self._predicate = predicate or (lambda request: True)
        self._pattern = re.compile("^" + "[^/]+".join(re.escape(part) for part in re.split(r"\{[^{}]+\}", template)) + "$")
        self._answers: List[Any] = []
        self._calls: List[HttpRequest] = []

    def matches(self, request: HttpRequest) -> bool:
        return request.method == self.method and bool(self._pattern.match(urlsplit(request.url).path)) and self._predicate(request)

    def reply(self, status: int = 200, json: Any = _NO_JSON, body: Optional[bytes] = None, headers: Sequence[Tuple[str, str]] = ()) -> "MockRoute":
        """Adds an answer. Answers are used in order; the last one repeats."""
        if body is None:
            body = b"" if json is _NO_JSON else encode_json(json)
        content_type = () if json is _NO_JSON else (("content-type", "application/json"),)
        self._answers.append(HttpResponse(status, content_type + tuple(headers), body))
        return self

    def reply_error(self, error: BaseException) -> "MockRoute":
        self._answers.append(error)
        return self

    def narrow(self, predicate: RequestPredicate) -> "MockRoute":
        """A new route for the same operation that only answers requests matching predicate."""
        return self._transport.route(self.method, self.template, predicate)

    @property
    def calls(self) -> List[HttpRequest]:
        return list(self._calls)

    def answer(self, request: HttpRequest) -> HttpResponse:
        self._calls.append(request)
        if not self._answers:
            raise AssertionError("mock for " + self.method + " " + self.template + " has no answer")
        answer = self._answers[min(len(self._calls), len(self._answers)) - 1]
        if isinstance(answer, BaseException):
            raise answer
        return answer


class MockTransport:
    def __init__(self) -> None:
        self._routes: List[MockRoute] = []
        self._calls: List[HttpRequest] = []

    def route(self, method: str, template: str, predicate: Optional[RequestPredicate] = None) -> MockRoute:
        route = MockRoute(self, method, template, predicate)
        self._routes.append(route)
        return route

    @property
    def calls(self) -> List[HttpRequest]:
        return list(self._calls)

    def send(self, request: HttpRequest, options: SendOptions) -> HttpResponse:
        """The Transport function; routes added later take priority."""
        self._calls.append(request)
        for route in reversed(self._routes):
            if route.matches(request):
                return route.answer(request)
        raise AssertionError("no mock for " + request.method + " " + urlsplit(request.url).path)
# @end

# @block       testing.operation_mock
# @summary     A typed mock for one operation: returns() turns values into their wire form and checks them against the response type, fails() and raises() simulate errors, calls records requests.
# @versions    >=3.8
# @source      [1] https://docs.python.org/3/library/json.html#json.loads
# @quote       [1] "deserialize s (a str, bytes or bytearray instance containing a JSON document) to a Python object"
# @retrieved   2026-12-05
# @tests       tests/test_testing.py
# @requirement SDKL-MOCK-002
class OperationMock:
    def __init__(self, name: str, route: MockRoute, decode: Optional[Decoder[Any]] = None, encode: Optional[Callable[[Any], Any]] = None) -> None:
        """encode turns a value given to returns() into its JSON form, e.g. adding a union tag; None when no help is needed."""
        self.name = name
        self._route = route
        self._decode = decode
        self._encode = encode

    def returns(self, value: Any) -> "OperationMock":
        """Answers with a success; the value is checked against the operation's response type first."""
        if isinstance(value, (bytes, bytearray)):
            self._route.reply(200, body=bytes(value))
            return self
        if value is not None and self._encode is not None:
            value = self._encode(value)
        if self._decode is not None:
            self._decode(_json.loads(encode_json(value)), "$")
        self._route.reply(200, json=value) if value is not None else self._route.reply(200)
        return self

    def fails(self, status: int, body: Any = _NO_JSON) -> "OperationMock":
        """Answers with an HTTP error status and an optional JSON body."""
        self._route.reply(status, json=body)
        return self

    def raises(self, error: BaseException) -> "OperationMock":
        """Makes the call fail without a response, e.g. a network error or a timeout."""
        self._route.reply_error(error)
        return self

    @property
    def then(self) -> "OperationMock":
        """Reads naturally between answers: mock.op.fails(503).then.returns(value)."""
        return self

    def when(self, predicate: RequestPredicate) -> "OperationMock":
        """A mock for the same operation that only answers requests matching predicate."""
        return OperationMock(self.name, self._route.narrow(predicate), self._decode, self._encode)

    @property
    def calls(self) -> List[HttpRequest]:
        return self._route.calls
# @end

# @block       testing.fake_clock
# @summary     A clock for tests that moves only when slept or advanced, so retries and expiries run instantly.
# @versions    >=3.8
# @source      [1] https://docs.python.org/3/library/time.html#time.monotonic
# @quote       [1] "Return the value (in fractional seconds) of a monotonic clock, i.e. a clock that cannot go backwards."
# @retrieved   2026-12-05
# @tests       tests/test_testing.py
# @requirement SDKL-MOCK-002
class FakeClock:
    def __init__(self, start: int = 0) -> None:
        self._now = start

    def now(self) -> int:
        return self._now

    def sleep(self, ms: int) -> None:
        self._now += ms

    def advance(self, ms: int) -> None:
        self._now += ms
# @end
