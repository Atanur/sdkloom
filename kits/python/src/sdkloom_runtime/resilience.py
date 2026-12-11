# sdkloom Python kit: redirects and retries, the two loops around the transport (spec/resilience.md).
from __future__ import absolute_import, division, unicode_literals

import random
import re
import uuid
from email.utils import mktime_tz, parsedate_tz

from .compat import Record, text_type, urljoin, urlsplit
from .context import SystemClock
from .errors import TransportError, is_retryable_status
from .http import HttpRequest

try:  # type names for type checkers; Python 2.7 has no typing module
    from typing import Callable, Optional, Tuple  # noqa: F401

    from .http import HttpResponse  # noqa: F401
except ImportError:  # pragma: no cover
    pass

# @block       client.redirect
# @summary     Follows 301, 302, 303, 307 and 308 on behalf of a transport that never does, per attempt: Location is resolved against the request URL, an https request is never sent to http, 303 (and 301 or 302 for anything but GET or HEAD) becomes a body-less GET, Authorization, Cookie and Proxy-Authorization are removed for good once the origin changes, and the last 3xx is the answer when Location is missing or max_redirects (default 5) is reached.
# @versions    >=2.7
# @source      [1] https://www.rfc-editor.org/rfc/rfc9110#section-15.4
# @quote       [1] "The 3xx (Redirection) class of status code indicates that further action needs to be taken by the user agent in order to fulfill the request."
# @source      [2] https://www.rfc-editor.org/rfc/rfc9110#section-15.4.4
# @quote       [2] "The 303 (See Other) status code indicates that the server is redirecting the user agent to a different resource"
# @source      [3] https://www.rfc-editor.org/rfc/rfc3986#section-5
# @quote       [3] "This section defines the process of resolving a URI reference within a context that allows relative references"
# @retrieved   2026-12-11
# @tests       tests/test_resilience.py::RedirectTests
# @requirement SDKL-HTTP-014
DEFAULT_MAX_REDIRECTS = 5
_REDIRECTS = (301, 302, 303, 307, 308)
_NO_BODY_METHODS = ("GET", "HEAD")
_CREDENTIALS = ("Authorization", "Cookie", "Proxy-Authorization")
_BODY_HEADERS = ("Content-Type", "Content-Length")
_DEFAULT_PORTS = {"http": 80, "https": 443}


def origin_of(url):
    # type: (str) -> Tuple[str, str, Optional[int]]
    """Scheme, host and port of a URL, lower-cased, a missing port being the scheme's default."""
    parts = urlsplit(url)
    scheme = (parts.scheme or "").lower()
    try:
        port = parts.port
    except ValueError:  # a malformed port: the origin is not comparable, so it differs from every other
        return (scheme, (parts.hostname or "").lower(), -1)
    return (scheme, (parts.hostname or "").lower(), port if port is not None else _DEFAULT_PORTS.get(scheme))


def _redirected(current, status, target):
    # type: (HttpRequest, int, str) -> HttpRequest
    """The request a redirect asks for: the old method and body, or a body-less GET; no credentials for a new origin."""
    changes_method = status == 303 or (status in (301, 302) and current.method.upper() not in _NO_BODY_METHODS)
    moved = HttpRequest(current.method, target, current.headers, current.body)
    if changes_method:
        moved = HttpRequest("GET", target, moved.headers, None)
        for name in _BODY_HEADERS:
            moved = moved.without_header(name)
    if origin_of(current.url) != origin_of(target):
        for name in _CREDENTIALS:
            moved = moved.without_header(name)
    return moved


def follow_redirects(send, request, max_redirects, cancel=None):
    # type: (Callable[[HttpRequest], HttpResponse], HttpRequest, int, Optional[object]) -> HttpResponse
    """send(request), then the requests its 3xx answers ask for, up to max_redirects of them; the last response is returned."""
    response = send(request)
    followed = 0
    while followed < max_redirects and response.status in _REDIRECTS:
        location = response.header("location")
        if not location:
            break
        target = urljoin(request.url, location.strip())
        scheme = (urlsplit(target).scheme or "").lower()
        if scheme not in _DEFAULT_PORTS or (urlsplit(request.url).scheme.lower() == "https" and scheme != "https"):
            break
        if cancel is not None and cancel.is_set():  # type: ignore[attr-defined]
            raise TransportError("cancelled")
        request = _redirected(request, response.status, target)
        followed += 1
        response = send(request)
    return response
# @end


# @block       client.retry
# @summary     The retry policy (off by default) and its loop around one attempt: a 408, 429 or 5xx answer, or a network or timeout failure, is sent again up to max_retries times when the request is idempotent (GET, HEAD, OPTIONS, PUT, DELETE, TRACE), carries the idempotency header or retry_non_idempotent is set; the wait is Retry-After (seconds or an HTTP-date against the client clock, capped at max_delay_ms) or the exponential backoff with optional jitter, slept on the client clock; a POST or PATCH may get one random Idempotency-Key for all its attempts; a cancelled call stops waiting.
# @versions    >=2.7
# @source      [1] https://www.rfc-editor.org/rfc/rfc9110#section-10.2.3
# @quote       [1] "to indicate how long the user agent ought to wait before making a follow-up request."
# @source      [2] https://www.rfc-editor.org/rfc/rfc9110#section-9.2.2
# @quote       [2] "if the intended effect on the server of multiple identical requests with that method is the same as the effect for a single such request."
# @source      [3] https://www.rfc-editor.org/rfc/rfc9110#section-15.5.9
# @quote       [3] "The 408 (Request Timeout) status code indicates that the server did not receive a complete request message within the time that it was prepared to wait."
# @source      [4] https://docs.python.org/3/library/email.utils.html#email.utils.mktime_tz
# @quote       [4] "Turn a 10-tuple as returned by parsedate_tz() into a UTC timestamp (seconds since the Epoch)."
# @source      [5] https://docs.python.org/3/library/uuid.html#uuid.uuid4
# @quote       [5] "Generate a random UUID in a cryptographically-secure method"
# @source      [6] https://docs.python.org/3/library/threading.html#threading.Event.wait
# @quote       [6] "Block as long as the internal flag is false and the timeout, if given, has not expired."
# @retrieved   2026-12-11
# @tests       tests/test_resilience.py::RetryTests
# @tests       tests/test_resilience.py::RetryAfterTests
# @requirement SDKL-RETRY-001
# @requirement SDKL-RETRY-002
# @requirement SDKL-RETRY-003
# @requirement SDKL-ERR-004
# @requirement SDKL-LIFE-002
_REPEATABLE_METHODS = ("GET", "HEAD", "OPTIONS", "PUT", "DELETE", "TRACE")
_KEYED_METHODS = ("POST", "PATCH")
_DELTA_SECONDS = re.compile(r"^[0-9]+$")
_MS = 1000
_MIN_JITTER = 0.5


class RetryPolicy(Record):
    """max_retries (0: off), initial_delay_ms, max_delay_ms (also the cap for Retry-After), jitter (each backoff times a
    random factor in [0.5, 1.0)), retry_non_idempotent, idempotency_header and auto_idempotency_key (a random UUID for a
    POST or PATCH that has none, the same on every attempt)."""

    _fields = ("max_retries", "initial_delay_ms", "max_delay_ms", "jitter", "retry_non_idempotent", "idempotency_header", "auto_idempotency_key")
    _defaults = {
        "max_retries": 0,
        "initial_delay_ms": 500,
        "max_delay_ms": 30000,
        "jitter": True,
        "retry_non_idempotent": False,
        "idempotency_header": "Idempotency-Key",
        "auto_idempotency_key": False,
    }


def may_repeat(request, policy):
    # type: (HttpRequest, RetryPolicy) -> bool
    """Whether sending the request again is safe: an idempotent method, an idempotency key, or the policy's say-so."""
    return request.method.upper() in _REPEATABLE_METHODS or request.header(policy.idempotency_header) is not None or policy.retry_non_idempotent


def backoff_ms(policy, attempt):
    # type: (RetryPolicy, int) -> int
    """The wait after attempt n: min(max_delay_ms, initial_delay_ms * 2^(n-1)), times a factor in [0.5, 1.0) with jitter."""
    delay = min(policy.max_delay_ms, policy.initial_delay_ms * (2 ** (attempt - 1)))
    return int(delay * (_MIN_JITTER + _MIN_JITTER * random.random())) if policy.jitter else int(delay)


def retry_after_ms(value, now_ms, max_delay_ms):
    # type: (Optional[str], int, int) -> Optional[int]
    """Retry-After as a wait in milliseconds, between 0 and max_delay_ms; delta-seconds or an HTTP-date (against now_ms,
    epoch milliseconds). None when absent or unreadable."""
    if value is None:
        return None
    text = value.strip()
    if _DELTA_SECONDS.match(text):
        wait = int(text) * _MS
    else:
        try:
            parsed = parsedate_tz(text)
            if parsed is None:
                return None
            wait = int(mktime_tz(parsed)) * _MS - now_ms
        except (TypeError, ValueError, OverflowError):
            return None
    return max(0, min(max_delay_ms, wait))


def with_idempotency_key(request, policy, key):
    # type: (HttpRequest, RetryPolicy, Optional[str]) -> HttpRequest
    """The request with the call's idempotency key, or with a fresh one when the policy asks for it and a POST or PATCH has none."""
    if key is not None:
        return request.with_header(policy.idempotency_header, key)
    if policy.auto_idempotency_key and request.method.upper() in _KEYED_METHODS and request.header(policy.idempotency_header) is None:
        return request.with_header(policy.idempotency_header, text_type(uuid.uuid4()))
    return request


def _check(cancel):
    # type: (Optional[object]) -> None
    if cancel is not None and cancel.is_set():  # type: ignore[attr-defined]
        raise TransportError("cancelled")


def _wait(clock, ms, cancel):
    # type: (object, int, Optional[object]) -> None
    """Sleeps on the client's clock; a call that is cancelled meanwhile stops waiting and fails as cancelled."""
    _check(cancel)
    if cancel is not None and isinstance(clock, SystemClock):
        cancel.wait(ms / _MS)  # type: ignore[attr-defined]
    else:
        clock.sleep(ms)  # type: ignore[attr-defined]
    _check(cancel)


def send_with_retries(attempt, request, policy, clock, key=None, cancel=None):
    # type: (Callable[[HttpRequest], HttpResponse], HttpRequest, RetryPolicy, object, Optional[str], Optional[object]) -> HttpResponse
    """attempt(request) again while the outcome is retryable and repeating the request is allowed, at most
    policy.max_retries times; the final response is returned, the final failure raised."""
    current = with_idempotency_key(request, policy, key)
    repeatable = may_repeat(current, policy)
    number = 1
    while True:
        _check(cancel)
        try:
            response = attempt(current)
        except TransportError as error:
            if not (error.retryable and repeatable and number <= policy.max_retries):
                raise
            wait = backoff_ms(policy, number)
        else:
            if not (is_retryable_status(response.status) and repeatable and number <= policy.max_retries):
                return response
            given = retry_after_ms(response.header("retry-after"), clock.now(), policy.max_delay_ms)  # type: ignore[attr-defined]
            wait = given if given is not None else backoff_ms(policy, number)
        _wait(clock, wait, cancel)
        number += 1
# @end
