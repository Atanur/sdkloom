# sdkloom Python kit: request lifecycle events, W3C trace context and a tracer hook. No dependencies.
from __future__ import absolute_import, division, unicode_literals

import binascii
import os
import re

from .compat import Record, text_type
from .context import LISTENER_ERROR
from .errors import request_id_of

try:  # type names for type checkers; Python 2.7 has no typing module
    from typing import Any, Callable, Dict, Mapping, Optional  # noqa: F401

    from .http import HttpRequest, HttpResponse  # noqa: F401
except ImportError:  # pragma: no cover
    pass

# @block       observe.lifecycle
# @summary     Built-in request lifecycle events (request.start, request.retry, request.end, request.error) with operation, method, path, query-free url, attempt, status, durationMs and requestId, a W3C traceparent formatter and parser, and a Tracer hook (start_span returning a span with end) that adapts to OpenTelemetry or any logger without a dependency.
# @versions    >=2.7
# @source      [1] https://www.w3.org/TR/trace-context/
# @quote       [1] "The traceparent HTTP header field identifies the incoming request in a tracing system."
# @source      [2] https://docs.python.org/3/library/os.html#os.urandom
# @quote       [2] "Return a bytestring of size random bytes suitable for cryptographic use."
# @retrieved   2026-12-08
# @tests       tests/test_observe.py
# @requirement SDKL-OBS-001
# @requirement SDKL-OBS-002
REQUEST_START = "request.start"
REQUEST_RETRY = "request.retry"
REQUEST_END = "request.end"
REQUEST_ERROR = "request.error"

_HEX = re.compile(r"^[0-9a-f]+$")
_ZEROS = re.compile(r"^0+$")
_TRACE_ID_LENGTH = 32
_SPAN_ID_LENGTH = 16
_FLAGS_LENGTH = 2
_SAMPLED_FLAG = 1
_PARTS = 4


class Traceparent(Record):
    """trace_id (32 hex digits), span_id (16) and whether the trace is sampled."""

    _fields = ("trace_id", "span_id", "sampled")


class SpanResult(Record):
    """What a span learns when its call finishes: status and request_id (None without a response), attempts, duration_ms and error (None unless the call failed)."""

    _fields = ("status", "request_id", "attempts", "duration_ms", "error")
    _defaults = {"status": None, "request_id": None, "error": None}


class Span(object):
    """One traced call. traceparent, when set, is sent as the traceparent header; end(result) gets the SpanResult."""

    traceparent = None  # type: Optional[str]

    def end(self, result):
        # type: (SpanResult) -> None
        pass


class Tracer(object):
    """Starts a span per call; adapts to OpenTelemetry (tracer.start_span(name, attributes=attributes)) or to a logger."""

    def start_span(self, name, attributes):
        # type: (str, Mapping[str, Any]) -> Span
        return Span()


def _random_hex(length):
    # type: (int) -> str
    text = binascii.hexlify(os.urandom(length // 2)).decode("ascii")
    return text[:-1] + "1" if _ZEROS.match(text) else text


def new_trace_id():
    # type: () -> str
    """A random 32-hex-digit trace id that is not all zeros."""
    return _random_hex(_TRACE_ID_LENGTH)


def new_span_id():
    # type: () -> str
    """A random 16-hex-digit span id that is not all zeros."""
    return _random_hex(_SPAN_ID_LENGTH)


def _is_id(value, length):
    # type: (str, int) -> bool
    return len(value) == length and _HEX.match(value) is not None and _ZEROS.match(value) is None


def format_traceparent(trace_id, span_id, sampled=True):
    # type: (str, str, bool) -> str
    """"00-<trace id>-<span id>-<flags>"; the ids must be lower-case hex of the right length and not all zeros."""
    if not _is_id(trace_id, _TRACE_ID_LENGTH):
        raise ValueError("trace id must be 32 lower-case hex digits and not all zeros")
    if not _is_id(span_id, _SPAN_ID_LENGTH):
        raise ValueError("span id must be 16 lower-case hex digits and not all zeros")
    return "00-" + trace_id + "-" + span_id + ("-01" if sampled else "-00")


def new_traceparent(sampled=True):
    # type: (bool) -> str
    """A new traceparent with random ids."""
    return format_traceparent(new_trace_id(), new_span_id(), sampled)


def parse_traceparent(value):
    # type: (str) -> Optional[Traceparent]
    """Reads a traceparent header; None when it is malformed (so a caller starts a new trace)."""
    parts = value.strip().split("-")
    if len(parts) < _PARTS:
        return None
    version, trace_id, span_id, flags = parts[0], parts[1], parts[2], parts[3]
    if len(version) != _FLAGS_LENGTH or _HEX.match(version) is None or version == "ff":
        return None
    if version == "00" and len(parts) != _PARTS:
        return None
    if not _is_id(trace_id, _TRACE_ID_LENGTH) or not _is_id(span_id, _SPAN_ID_LENGTH):
        return None
    if len(flags) != _FLAGS_LENGTH or _HEX.match(flags) is None:
        return None
    return Traceparent(trace_id, span_id, (int(flags, 16) & _SAMPLED_FLAG) == _SAMPLED_FLAG)


def safe_url(url):
    # type: (str) -> str
    """A URL without its query string and fragment: both can carry credentials."""
    return re.sub(r"[?#].*$", "", url, flags=re.DOTALL)


def log_listener(log):
    # type: (Callable[[str, str, Mapping[str, Any]], None]) -> Callable[[str, Mapping[str, Any]], None]
    """A listener that writes every event to log(level, name, fields): "error" for request.error, "warn" for request.retry, else "info"."""

    def listener(name, fields):
        # type: (str, Mapping[str, Any]) -> None
        log("error" if name == REQUEST_ERROR else "warn" if name == REQUEST_RETRY else "info", name, fields)

    return listener


class CallObserver(object):
    """Reports the lifecycle of one call to the listeners and the tracer; neither can break the call."""

    def __init__(self, emit, clock, tracer, operation, first):
        # type: (Callable[[str, Mapping[str, Any]], None], Any, Optional[Tracer], Any, HttpRequest) -> None
        self._emit = emit
        self._clock = clock
        self._operation = operation
        self._started_at = clock.now()
        self._attempts = 0
        self._previous = {}  # type: Dict[str, Any]
        self._span = None  # type: Optional[Span]
        if tracer is not None:
            try:
                self._span = tracer.start_span(
                    operation.method + " " + operation.path,
                    {"http.request.method": operation.method, "url.full": safe_url(first.url), "sdkloom.operation": operation.name, "sdkloom.path": operation.path},
                )
            except Exception as error:  # noqa: BLE001 - a tracer must never break a call
                self._report("tracer.start_span", error)
        parent = getattr(self._span, "traceparent", None)
        self.request = first if parent is None or first.header("traceparent") is not None else first.with_header("traceparent", parent)
        emit(REQUEST_START, self._base(self.request, 1))

    def _report(self, event, error):
        # type: (str, BaseException) -> None
        self._emit(LISTENER_ERROR, {"event": event, "error": text_type(error)})

    def _base(self, request, attempt):
        # type: (HttpRequest, int) -> Dict[str, Any]
        operation = self._operation
        return {"operation": operation.name, "method": operation.method, "path": operation.path, "url": safe_url(request.url), "attempt": attempt}

    def wrap(self, send):
        # type: (Callable[[HttpRequest], HttpResponse]) -> Callable[[HttpRequest], HttpResponse]
        """Counts transport attempts; every attempt after the first reports request.retry."""

        def attempt(current):
            # type: (HttpRequest) -> HttpResponse
            self._attempts += 1
            if self._attempts > 1:
                fields = self._base(current, self._attempts)
                fields.update(self._previous)
                self._emit(REQUEST_RETRY, fields)
            try:
                response = send(current)
            except Exception as error:
                self._previous = {"error": text_type(error)}
                raise
            self._previous = {"status": response.status}
            return response

        return attempt

    def _finish(self, event, extra, result):
        # type: (str, Dict[str, Any], SpanResult) -> None
        fields = self._base(self.request, self._attempts)
        fields.update(extra)
        fields["durationMs"] = result.duration_ms
        self._emit(event, fields)
        if self._span is not None:
            try:
                self._span.end(result)
            except Exception as error:  # noqa: BLE001 - a tracer must never break a call
                self._report("tracer.end", error)

    def ok(self, response):
        # type: (HttpResponse) -> None
        """The final response was a 2xx."""
        request_id = request_id_of(response)
        duration = self._clock.now() - self._started_at
        extra = {"status": response.status}
        if request_id is not None:
            extra["requestId"] = request_id
        self._finish(REQUEST_END, extra, SpanResult(response.status, request_id, self._attempts, duration))

    def fail(self, error):
        # type: (BaseException) -> None
        """The call failed: an ApiError for a non-2xx response, or any error raised on the way."""
        status = getattr(error, "status", None)
        request_id = getattr(error, "request_id", None)
        message = text_type(error)
        duration = self._clock.now() - self._started_at
        extra = {"error": message}  # type: Dict[str, Any]
        if status is not None:
            extra["status"] = status
        if request_id is not None:
            extra["requestId"] = request_id
        self._finish(REQUEST_ERROR, extra, SpanResult(status, request_id, self._attempts, duration, message))


def observe_call(emit, clock, tracer, operation, first):
    # type: (Callable[[str, Mapping[str, Any]], None], Any, Optional[Tracer], Any, HttpRequest) -> CallObserver
    """Starts observing one call: emits request.start and asks the tracer for a span."""
    return CallObserver(emit, clock, tracer, operation, first)

# @end
