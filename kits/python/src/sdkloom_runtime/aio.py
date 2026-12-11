# sdkloom Python kit: running the blocking client from asyncio (Python 3.8 and later).

import asyncio
import contextvars
import threading
from typing import Any, AsyncGenerator

from .client import call_operation, chain_entries
from .credentials import CredentialError, credential_text, is_awaitable, provider_failed
from .context import SystemClock
from .wait import WaitTimeoutError

# @block       aio.executor
# @summary     Runs the blocking client from asyncio without blocking the event loop: each call, and each step of an event stream, runs on an executor thread (the loop's default executor) with a copy of the caller's context variables, so middleware and the transport behave exactly as in the blocking client. Cancelling the awaiting task stops the wait at once and tells the call to stop: a request already on the wire may finish in the background, but a retry's wait ends, no further attempt or redirect is sent, and nothing is left waiting on the thread. Event streams, and the chunks of a stream result, are read one item per await (nothing is collected in memory) and the underlying iterator is closed when the consumer stops.
# @versions    >=3.8
# @source      [1] https://docs.python.org/3/library/asyncio-eventloop.html#asyncio.loop.run_in_executor
# @quote       [1] "Arrange for func to be called in the specified executor passing args as positional arguments."
# @source      [2] https://docs.python.org/3/library/contextvars.html#contextvars.copy_context
# @quote       [2] "Returns a copy of the current Context object."
# @source      [3] https://docs.python.org/3/glossary.html#term-asynchronous-iterator
# @quote       [3] "An object that implements the __aiter__() and __anext__() methods."
# @retrieved   2026-12-06
# @tests       tests/test_aio.py
# @requirement SDKL-ASYNC-001
# @requirement SDKL-LIFE-002
_DONE = object()


async def run_blocking(function, *args):
    """function(*args) on an executor thread; the caller's context variables are copied to it."""
    context = contextvars.copy_context()
    return await asyncio.get_running_loop().run_in_executor(None, context.run, function, *args)  # type: ignore[arg-type]


def _next(iterator):
    return next(iterator, _DONE)


async def iterate_blocking(iterator):
    # type: (Any) -> AsyncGenerator[Any, None]
    """The items of a blocking iterator as an async generator: one item is produced per await, and the iterator is closed
    when the generator ends or is closed."""
    try:
        while True:
            item = await run_blocking(_next, iterator)
            if item is _DONE:
                return
            yield item
    finally:
        close = getattr(iterator, "close", None)
        if close is not None:
            try:
                await run_blocking(close)
            except ValueError:
                # The consumer was cancelled while a step still ran on its thread: a generator cannot be closed
                # until that step returns; it is closed when it is garbage collected.
                pass


async def call_async(runtime, spec, args, options=None):
    """call_operation on an executor thread: the same middleware, transport and errors as the blocking call. A credential
    given as a function is called on an executor thread too and, when it returns an awaitable, awaited on the event loop.
    When the awaiting task is cancelled the call is told to stop (a cancelled TransportError on its thread, which nobody awaits)."""
    resolved = await _resolve_credentials(runtime, spec)
    cancel = threading.Event()
    try:
        return await run_blocking(call_operation, runtime, spec, args, options, resolved, cancel)
    except asyncio.CancelledError:
        cancel.set()
        raise


async def _resolve_credentials(runtime, spec):
    # type: (Any, Any) -> Any
    """The credential texts (or the CredentialError that resolving one raised, raised later inside the call) of the
    middleware this operation runs; None when it has no credential."""
    resolved = {}
    for item in chain_entries(runtime, spec):
        for field in item.credentials:
            source = item.config.get(field)
            if not callable(source):
                continue
            try:
                value = await run_blocking(source)
                if is_awaitable(value):
                    value = await value
                resolved[(item.name, field)] = credential_text(item.name, field, value)
            except CredentialError as error:
                resolved[(item.name, field)] = error
            except Exception as error:  # noqa: BLE001 - reported as a CredentialError
                resolved[(item.name, field)] = provider_failed(item.name, field, error)
    return resolved or None
# @end


# @block       aio.paginate
# @summary     Walks the pages of a paginated operation lazily as an async generator: awaits a page, yields its items, asks for the next call's parameters (None ends), so callers write one async for loop.
# @versions    >=3.8
# @source      [1] https://docs.python.org/3/glossary.html#term-asynchronous-generator
# @quote       [1] "Informally used to mean either an asynchronous generator function or an asynchronous generator iterator, depending on context."
# @retrieved   2026-12-06
# @tests       tests/test_aio.py
# @requirement SDKL-PAGE-001
# @requirement SDKL-ASYNC-001


async def paginate_async(first, fetch, items, next_params):
    """Every item of every page, fetched one page at a time as the caller iterates; fetch is a coroutine function."""
    params = first
    while params is not None:
        page = await fetch(params)
        found = items(page)
        for item in found:
            yield item
        params = next_params(params, page, found)
# @end


# @block       aio.wait
# @summary     Waits for a long-running operation like the blocking wait: polls until the result says the work is done and raises WaitTimeoutError when the next poll would come after the deadline; between polls the system clock waits on the event loop, any other clock (a fake one in tests) is slept on an executor thread.
# @versions    >=3.8
# @source      [1] https://www.rfc-editor.org/rfc/rfc9110#section-15.3.3
# @quote       [1] "The 202 (Accepted) status code indicates that the request has been accepted for processing, but the processing has not been completed."
# @source      [2] https://docs.python.org/3/library/asyncio-task.html#asyncio.sleep
# @quote       [2] "Block for delay seconds."
# @retrieved   2026-12-06
# @tests       tests/test_aio.py
# @requirement SDKL-WAIT-001
# @requirement SDKL-ASYNC-001


async def wait_until_async(first, poll, done, clock, interval_ms, timeout_ms):
    """Polls until done(result); the first result comes from starting the work; poll is a coroutine function."""
    deadline = clock.now() + timeout_ms
    current = first
    while not done(current):
        if clock.now() + interval_ms > deadline:
            raise WaitTimeoutError("the work did not finish within %d ms" % timeout_ms, current)
        if isinstance(clock, SystemClock):
            await asyncio.sleep(interval_ms / 1000)
        else:
            await run_blocking(clock.sleep, interval_ms)
        current = await poll(current)
    return current
# @end
