# sdkloom Python kit: the middleware pipeline.
from __future__ import annotations

from typing import Callable, Sequence

from .http import HttpRequest, HttpResponse

# @block       pipeline.run
# @summary     Runs handlers in order around a final step; each handler may call next zero or more times.
# @versions    >=3.8
# @source      [1] https://www.rfc-editor.org/rfc/rfc9110#section-15.6
# @quote       [1] "The 5xx (Server Error) class of status code indicates that the server is aware that it has erred or is incapable of performing the requested method."
# @retrieved   2026-12-05
# @tests       tests/test_client.py
# @requirement SDKL-PIPE-001
Next = Callable[[HttpRequest], HttpResponse]
Handler = Callable[[HttpRequest, Next], HttpResponse]


def run_pipeline(handlers: Sequence[Handler], request: HttpRequest, last: Next) -> HttpResponse:
    def step(index: int) -> Next:
        def call(current: HttpRequest) -> HttpResponse:
            if index >= len(handlers):
                return last(current)
            return handlers[index](current, step(index + 1))

        return call

    return step(0)(request)
# @end
