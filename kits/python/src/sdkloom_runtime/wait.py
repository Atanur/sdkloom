# sdkloom Python kit: waiting for a long-running operation.

from __future__ import absolute_import, division, unicode_literals

try:  # type names for annotations; Python 2.7 has no typing module
    from typing import Any, Callable, TypeVar  # noqa: F401

    R = TypeVar("R")
except ImportError:  # pragma: no cover - Python 2.7
    pass

# @block       lro.wait
# @summary     Waits for a long-running operation: polls until the result says the work is done, sleeping on the client's clock between polls, and raises WaitTimeoutError when the next poll would come after the deadline.
# @versions    >=2.7
# @source      [1] https://www.rfc-editor.org/rfc/rfc9110#section-15.3.3
# @quote       [1] "The 202 (Accepted) status code indicates that the request has been accepted for processing, but the processing has not been completed."
# @retrieved   2026-12-06
# @tests       tests/test_wait.py
# @requirement SDKL-WAIT-001


class WaitTimeoutError(Exception):
    """The work did not finish within the wait's timeout; last is the last result read."""

    name = "WaitTimeoutError"

    def __init__(self, message, last):
        # type: (str, Any) -> None
        super(WaitTimeoutError, self).__init__(message)
        self.last = last


def wait_until(first, poll, done, clock, interval_ms, timeout_ms):
    # type: (R, Callable[[R], R], Callable[[R], bool], Any, int, int) -> R
    """Polls until done(result); the first result comes from starting the work."""
    deadline = clock.now() + timeout_ms
    current = first
    while not done(current):
        if clock.now() + interval_ms > deadline:
            raise WaitTimeoutError("the work did not finish within %d ms" % timeout_ms, current)
        clock.sleep(interval_ms)
        current = poll(current)
    return current
# @end
