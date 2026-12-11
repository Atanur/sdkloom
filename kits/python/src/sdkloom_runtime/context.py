# sdkloom Python kit: the capabilities a middleware receives as ctx.
from __future__ import absolute_import, division, unicode_literals

import threading
import time

from .compat import TYPE_CHECKING, Record, replace, text_type
from .http import HttpRequest

try:  # type names for annotations in generated code and type checkers; Python 2.7 has no typing module
    from typing import Any, Callable, Dict, Mapping, Optional, Sequence, Tuple  # noqa: F401

    from .http import HttpResponse  # noqa: F401
except ImportError:  # pragma: no cover
    pass

# @block       context.create
# @summary     The capabilities a middleware gets through ctx: a clock (epoch milliseconds), the call's timeout, thread-safe per-client state with expiry, and events whose listeners can never break a call.
# @versions    >=2.7
# @source      [1] https://docs.python.org/3/library/time.html#time.time
# @quote       [1] "Return the time in seconds since the epoch as a floating-point number."
# @source      [2] https://docs.python.org/3/library/time.html#time.sleep
# @quote       [2] "Suspend execution of the calling thread for the given number of seconds."
# @source      [3] https://docs.python.org/3/library/threading.html#lock-objects
# @quote       [3] "A primitive lock is a synchronization primitive that is not owned by a particular thread when locked."
# @source      [4] https://docs.python.org/2.7/library/time.html
# @quote       [4] "Return the time in seconds since the epoch as a floating point number."
# @retrieved   2026-12-05
# @tests       tests/test_client.py
# @requirement SDKL-PIPE-002
class SystemClock(object):
    """Milliseconds since the epoch, which is also what a Retry-After date is compared with."""

    def now(self):
        # type: () -> int
        return int(time.time() * 1000)

    def sleep(self, ms):
        # type: (int) -> None
        time.sleep(ms / 1000)


class State(object):
    """Per-client storage shared by all calls, e.g. for a cached token. Thread-safe."""

    def __init__(self, clock):
        # type: (Any) -> None
        self._clock = clock
        self._lock = threading.Lock()
        self._entries = {}  # type: Dict[str, Tuple[Any, Optional[int]]]

    def _read(self, key):
        # type: (str) -> Any
        """The live value of a key (an expired one is removed); the caller holds the lock."""
        entry = self._entries.get(key)
        if entry is None:
            return None
        value, expires_at = entry
        if expires_at is not None and self._clock.now() >= expires_at:
            del self._entries[key]
            return None
        return value

    def _write(self, key, value, ttl_ms):
        # type: (str, Any, Optional[int]) -> None
        self._entries[key] = (value, None if ttl_ms is None else self._clock.now() + ttl_ms)

    def get(self, key):
        # type: (str) -> Any
        with self._lock:
            return self._read(key)

    def set(self, key, value, ttl_ms=None):
        # type: (str, Any, Optional[int]) -> None
        with self._lock:
            self._write(key, value, ttl_ms)

    def set_if_absent(self, key, value, ttl_ms=None):
        # type: (str, Any, Optional[int]) -> bool
        """Stores the value only when the key is absent or expired, atomically; True when it stored it."""
        with self._lock:
            if self._read(key) is not None:
                return False
            self._write(key, value, ttl_ms)
            return True

    def delete(self, key):
        # type: (str) -> None
        with self._lock:
            self._entries.pop(key, None)

    def delete_if(self, key, expected):
        # type: (str, str) -> None
        """Removes the value only when it is still the text `expected`, atomically."""
        with self._lock:
            value = self._read(key)
            if isinstance(value, text_type) and value == expected:
                del self._entries[key]


if TYPE_CHECKING:
    EventFields = Mapping[str, Any]
    EventListener = Callable[[str, EventFields], None]
else:
    try:
        EventFields = Mapping[str, Any]
        EventListener = Callable[[str, EventFields], None]
    except NameError:  # pragma: no cover - Python 2.7
        EventFields = EventListener = object
LISTENER_ERROR = "sdkloom.listener_error"


def create_emitter(listeners):
    # type: (Sequence[EventListener]) -> Callable[[str, EventFields], None]
    """Delivers events to every listener; a listener that raises is reported, never propagated."""

    def deliver(name, fields, skip):
        # type: (str, EventFields, Optional[EventListener]) -> None
        failures = []
        for listener in listeners:
            if listener is skip:
                continue
            try:
                listener(name, fields)
            except Exception as error:  # noqa: BLE001 - listeners must never break a call
                failures.append((listener, error))
        if name == LISTENER_ERROR:
            return
        for failed, failure in failures:
            deliver(LISTENER_ERROR, {"event": name, "error": text_type(failure)}, failed)

    return lambda name, fields: deliver(name, fields, None)


class OperationInfo(Record):
    """name, method and path of the operation being called."""

    _fields = ("name", "method", "path")


class SdkInfo(Record):
    """Which generated SDK a middleware runs in (name, version, language), e.g. for a User-Agent such as "acme-python/1.2.0"."""

    _fields = ("name", "version", "language")
    _defaults = {"language": "python"}


UNKNOWN_SDK = SdkInfo("", "", "python")


class Context(Record):
    """What a middleware gets as ctx: config, operation, clock, state, emit, send, sdk and timeout_ms (the call's own
    timeout, None when the call sets none)."""

    _fields = ("config", "operation", "clock", "state", "emit", "send", "sdk", "timeout_ms")
    _defaults = {"sdk": UNKNOWN_SDK, "timeout_ms": None}
    _secret = ("config",)

    def request(self, method, url):
        # type: (str, str) -> HttpRequest
        return HttpRequest(method, url)

    def with_config(self, config):
        # type: (Any) -> Context
        return replace(self, config=config)
# @end
