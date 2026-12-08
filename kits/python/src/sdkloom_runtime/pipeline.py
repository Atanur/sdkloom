# sdkloom Python kit: the middleware pipeline.
from __future__ import absolute_import, division, unicode_literals

from .compat import TYPE_CHECKING

try:  # type names for annotations in generated code and type checkers; Python 2.7 has no typing module
    from typing import Callable, Sequence  # noqa: F401

    from .http import HttpRequest, HttpResponse  # noqa: F401
except ImportError:  # pragma: no cover
    pass

# @block       pipeline.run
# @summary     Runs handlers in order around a final step; each handler may call next zero or more times.
# @versions    >=2.7
# @source      [1] https://www.rfc-editor.org/rfc/rfc9110#section-15.6
# @quote       [1] "The 5xx (Server Error) class of status code indicates that the server is aware that it has erred or is incapable of performing the requested method."
# @retrieved   2026-12-05
# @tests       tests/test_client.py
# @requirement SDKL-PIPE-001
if TYPE_CHECKING:
    Next = Callable[[HttpRequest], HttpResponse]
    Handler = Callable[[HttpRequest, Next], HttpResponse]
else:
    try:
        Next = Callable[[HttpRequest], HttpResponse]
        Handler = Callable[[HttpRequest, Next], HttpResponse]
    except NameError:  # pragma: no cover - Python 2.7
        Next = Handler = object


def run_pipeline(handlers, request, last):
    # type: (Sequence[Handler], HttpRequest, Next) -> HttpResponse
    def step(index):
        # type: (int) -> Next
        def call(current):
            # type: (HttpRequest) -> HttpResponse
            if index >= len(handlers):
                return last(current)
            return handlers[index](current, step(index + 1))

        return call

    return step(0)(request)
# @end
