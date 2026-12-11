# sdkloom Python kit: test helpers shipped inside every generated SDK.
from __future__ import absolute_import, division, unicode_literals

import re

from .compat import PY2, TYPE_CHECKING, json_loads, to_text, urlsplit
from .http import HttpResponse, StreamBody
from .models import encode_json
from .sse import encode_events

try:  # type names for type checkers; Python 2.7 has no typing module
    from typing import Any, Callable, List, Optional, Sequence, Tuple  # noqa: F401

    from .http import HttpRequest  # noqa: F401
    from .models import Decoder  # noqa: F401
    from .transport import SendOptions  # noqa: F401
except ImportError:  # pragma: no cover
    pass

# @block       testing.mock_transport
# @summary     A transport for tests: answers requests from routes registered by method and path template, records every call and fails requests no route answers. A streamed body is read whole when the call is recorded, so tests can compare it.
# @versions    >=2.7
# @source      [1] https://docs.python.org/3/library/json.html#json.dumps
# @quote       [1] "Serialize obj to a JSON formatted str using this conversion table."
# @retrieved   2026-12-05
# @tests       tests/test_testing.py
# @requirement SDKL-MOCK-001
if TYPE_CHECKING:
    RequestPredicate = Callable[[HttpRequest], bool]
else:
    try:
        RequestPredicate = Callable[[HttpRequest], bool]
    except NameError:  # pragma: no cover - Python 2.7
        RequestPredicate = object
_NO_JSON = object()


class MockRoute(object):
    def __init__(self, transport, method, template, predicate=None):
        # type: (MockTransport, str, str, Optional[RequestPredicate]) -> None
        self.method = method
        self.template = template
        self._transport = transport
        self._predicate = predicate or (lambda request: True)
        # {name} matches one segment, {+name} one or more.
        parts = re.split(r"(\{[^{}]+\})", template)
        self._pattern = re.compile("^" + "".join(re.escape(part) if index % 2 == 0 else (".+" if part.startswith("{+") else "[^/]+") for index, part in enumerate(parts)) + "$")
        self._answers = []  # type: List[Any]
        self._calls = []  # type: List[HttpRequest]

    @property
    def answered(self):
        # type: () -> bool
        """Whether the route has an answer yet."""
        return bool(self._answers)

    def matches(self, request):
        # type: (HttpRequest) -> bool
        return request.method == self.method and bool(self._pattern.match(urlsplit(request.url).path)) and self._predicate(request)

    def reply(self, status=200, json=_NO_JSON, body=None, headers=()):
        # type: (int, Any, Optional[bytes], Sequence[Tuple[str, str]]) -> MockRoute
        """Adds an answer. Answers are used in order; the last one repeats."""
        if body is None:
            body = b"" if json is _NO_JSON else encode_json(json)
        content_type = () if json is _NO_JSON else (("content-type", "application/json"),)
        self._answers.append(HttpResponse(status, content_type + tuple(headers), body))
        return self

    def reply_error(self, error):
        # type: (BaseException) -> MockRoute
        self._answers.append(error)
        return self

    def narrow(self, predicate):
        # type: (RequestPredicate) -> MockRoute
        """A new route for the same operation that only answers requests matching predicate."""
        return self._transport.route(self.method, self.template, predicate)

    @property
    def calls(self):
        # type: () -> List[HttpRequest]
        return list(self._calls)

    def answer(self, request):
        # type: (HttpRequest) -> HttpResponse
        self._calls.append(request)
        if not self._answers:
            raise AssertionError("mock for " + self.method + " " + self.template + " has no answer")
        answer = self._answers[min(len(self._calls), len(self._answers)) - 1]
        if isinstance(answer, BaseException):
            raise answer
        return answer


class MockTransport(object):
    def __init__(self):
        # type: () -> None
        self._routes = []  # type: List[MockRoute]
        self._calls = []  # type: List[HttpRequest]

    def route(self, method, template, predicate=None):
        # type: (str, str, Optional[RequestPredicate]) -> MockRoute
        route = MockRoute(self, method, template, predicate)
        self._routes.append(route)
        return route

    @property
    def calls(self):
        # type: () -> List[HttpRequest]
        return list(self._calls)

    def send(self, request, options):
        # type: (HttpRequest, SendOptions) -> HttpResponse
        """The Transport function; routes added later take priority, and one with answers beats one without."""
        if isinstance(request.body, StreamBody):
            # A test reads the recorded body; collecting it is what a real transport does by sending it.
            request = request.with_body(b"".join(bytes(chunk) for chunk in request.body))
        self._calls.append(request)
        matching = [route for route in reversed(self._routes) if route.matches(request)]
        answered = [route for route in matching if route.answered]
        if matching:
            return (answered or matching)[0].answer(request)
        raise AssertionError("no mock for " + request.method + " " + urlsplit(request.url).path)
# @end

# @block       testing.operation_mock
# @summary     A typed mock for one operation: returns() turns values into their wire form and checks them against the response type, fails() and raises() simulate errors, calls records requests.
# @versions    >=2.7
# @source      [1] https://docs.python.org/3/library/json.html#json.loads
# @quote       [1] "deserialize s (a str, bytes or bytearray instance containing a JSON document) to a Python object"
# @retrieved   2026-12-05
# @tests       tests/test_testing.py
# @requirement SDKL-MOCK-002
class OperationMock(object):
    def __init__(self, name, route, decode=None, encode=None, events=False, text=False):
        # type: (str, MockRoute, Optional[Decoder[Any]], Optional[Callable[[Any], Any]], bool, bool) -> None
        """encode turns a value given to returns() into its JSON form, e.g. adding a union tag; None when no help is needed.

        For an event stream (events=True) returns() takes a list of ServerSentEvent; decode and encode apply to each data.
        For a text result (text=True) returns() takes the text, answered as text/plain; None answers with no content.
        """
        self.name = name
        self._route = route
        self._decode = decode
        self._encode = encode
        self._events = events
        self._text = text

    def returns(self, value):
        # type: (Any) -> OperationMock
        """Answers with a success; the value is checked against the operation's response type first.

        bytes answer a bytes operation as they are; on Python 2.7, where "abc" is bytes, pass a bytearray instead.
        """
        if self._events:
            return self._emit(value)
        if value is None:
            # No result (an operation without one, or an optional one that is absent): 204 No Content.
            self._route.reply(204)
            return self
        if self._text:
            self._route.reply(200, body=to_text(value).encode("utf-8"), headers=(("content-type", "text/plain; charset=utf-8"),))
            return self
        if isinstance(value, bytearray) or (isinstance(value, bytes) and not PY2):
            self._route.reply(200, body=bytes(value))
            return self
        if self._encode is not None:
            value = self._encode(value)
        if self._decode is not None:
            self._decode(json_loads(encode_json(value).decode("utf-8")), "$")
        self._route.reply(200, json=value)
        return self

    def _emit(self, events):
        # type: (Sequence[Any]) -> OperationMock
        written = []
        for event in events:
            data = self._encode(event.data) if self._encode is not None else event.data
            if self._decode is not None:
                self._decode(json_loads(encode_json(data).decode("utf-8")), "$")
            written.append(type(event)(event.event, event.id, data))
        self._route.reply(200, body=encode_events(written), headers=(("content-type", "text/event-stream"),))
        return self

    def fails(self, status, body=_NO_JSON):
        # type: (int, Any) -> OperationMock
        """Answers with an HTTP error status and an optional JSON body."""
        self._route.reply(status, json=body)
        return self

    def raises(self, error):
        # type: (BaseException) -> OperationMock
        """Makes the call fail without a response, e.g. a network error or a timeout."""
        self._route.reply_error(error)
        return self

    @property
    def then(self):
        # type: () -> OperationMock
        """Reads naturally between answers: mock.op.fails(503).then.returns(value)."""
        return self

    def when(self, predicate):
        # type: (RequestPredicate) -> OperationMock
        """A mock for the same operation that only answers requests matching predicate."""
        return OperationMock(self.name, self._route.narrow(predicate), self._decode, self._encode, self._events, self._text)

    @property
    def calls(self):
        # type: () -> List[HttpRequest]
        return self._route.calls
# @end

# @block       testing.fake_clock
# @summary     A clock for tests that moves only when slept or advanced, so retries and expiries run instantly.
# @versions    >=2.7
# @source      [1] https://docs.python.org/3/library/time.html#time.monotonic
# @quote       [1] "Return the value (in fractional seconds) of a monotonic clock, i.e. a clock that cannot go backwards."
# @retrieved   2026-12-05
# @tests       tests/test_testing.py
# @requirement SDKL-MOCK-002
class FakeClock(object):
    def __init__(self, start=0):
        # type: (int) -> None
        self._now = start

    def now(self):
        # type: () -> int
        return self._now

    def sleep(self, ms):
        # type: (int) -> None
        self._now += ms

    def advance(self, ms):
        # type: (int) -> None
        self._now += ms
# @end
