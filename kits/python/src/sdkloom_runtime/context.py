# sdkloom Python kit: the capabilities a middleware receives as ctx.
from __future__ import annotations

import threading
import time
from dataclasses import dataclass, replace
from typing import Any, Callable, Dict, Mapping, Optional, Sequence, Tuple

from .http import HttpRequest, HttpResponse

# @block       context.create
# @summary     The capabilities a middleware gets through ctx: a clock, thread-safe per-client state with expiry, and events whose listeners can never break a call.
# @versions    >=3.8
# @source      [1] https://docs.python.org/3/library/time.html#time.monotonic
# @quote       [1] "Return the value (in fractional seconds) of a monotonic clock, i.e. a clock that cannot go backwards."
# @source      [2] https://docs.python.org/3/library/time.html#time.sleep
# @quote       [2] "Suspend execution of the calling thread for the given number of seconds."
# @source      [3] https://docs.python.org/3/library/threading.html#lock-objects
# @quote       [3] "A primitive lock is a synchronization primitive that is not owned by a particular thread when locked."
# @retrieved   2026-12-05
# @tests       tests/test_client.py
# @requirement SDKL-PIPE-002
class SystemClock:
    def now(self) -> int:
        return int(time.monotonic() * 1000)

    def sleep(self, ms: int) -> None:
        time.sleep(ms / 1000)


class State:
    """Per-client storage shared by all calls, e.g. for a cached token. Thread-safe."""

    def __init__(self, clock: Any) -> None:
        self._clock = clock
        self._lock = threading.Lock()
        self._entries: Dict[str, Tuple[Any, Optional[int]]] = {}

    def get(self, key: str) -> Any:
        with self._lock:
            entry = self._entries.get(key)
            if entry is None:
                return None
            value, expires_at = entry
            if expires_at is not None and self._clock.now() >= expires_at:
                del self._entries[key]
                return None
            return value

    def set(self, key: str, value: Any, ttl_ms: Optional[int] = None) -> None:
        with self._lock:
            self._entries[key] = (value, None if ttl_ms is None else self._clock.now() + ttl_ms)

    def delete(self, key: str) -> None:
        with self._lock:
            self._entries.pop(key, None)


EventFields = Mapping[str, Any]
EventListener = Callable[[str, EventFields], None]
LISTENER_ERROR = "sdkloom.listener_error"


def create_emitter(listeners: Sequence[EventListener]) -> Callable[[str, EventFields], None]:
    """Delivers events to every listener; a listener that raises is reported, never propagated."""

    def deliver(name: str, fields: EventFields, skip: Optional[EventListener]) -> None:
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
        for listener, error in failures:
            deliver(LISTENER_ERROR, {"event": name, "error": str(error)}, listener)

    return lambda name, fields: deliver(name, fields, None)


@dataclass(frozen=True)
class OperationInfo:
    name: str
    method: str
    path: str


@dataclass(frozen=True)
class SdkInfo:
    """Which generated SDK a middleware runs in, e.g. for a User-Agent such as "acme-python/1.2.0"."""

    name: str
    version: str
    language: str = "python"


UNKNOWN_SDK = SdkInfo("", "", "python")


@dataclass(frozen=True)
class Context:
    config: Any
    operation: OperationInfo
    clock: Any
    state: State
    emit: Callable[[str, EventFields], None]
    send: Callable[[HttpRequest], HttpResponse]
    sdk: SdkInfo = UNKNOWN_SDK

    def request(self, method: str, url: str) -> HttpRequest:
        return HttpRequest(method, url)

    def with_config(self, config: Any) -> "Context":
        return replace(self, config=config)
# @end
