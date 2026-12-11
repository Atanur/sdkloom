# @requirement SDKL-ASYNC-001
# @requirement SDKL-PAGE-001
# @requirement SDKL-WAIT-001
# @requirement SDKL-LIFE-002
import asyncio
import contextvars
import json
import threading
import time
import unittest

import support  # noqa: F401 - puts the kit on the path

from sdkloom_runtime.aio import call_async, iterate_blocking, paginate_async, run_blocking, wait_until_async
from sdkloom_runtime.client import ClientRuntime, OperationSpec, ParamSpec, entry
from sdkloom_runtime.credentials import CredentialError
from sdkloom_runtime.context import SdkInfo, State, SystemClock
from sdkloom_runtime.http import HttpResponse
from sdkloom_runtime.resilience import RetryPolicy
from sdkloom_runtime.testing import FakeClock
from sdkloom_runtime.wait import WaitTimeoutError

REQUEST_ID = contextvars.ContextVar("request_id", default="none")


class RunBlockingTests(unittest.IsolatedAsyncioTestCase):
    async def test_runs_the_function_on_another_thread_and_returns_its_value(self):
        caller = threading.get_ident()

        worker, value = await run_blocking(lambda a, b: (threading.get_ident(), a + b), 2, 3)

        self.assertNotEqual(worker, caller)
        self.assertEqual(value, 5)

    async def test_does_not_block_the_event_loop_while_the_function_waits(self):
        release = threading.Event()
        ticks = []

        async def ticker():
            for number in range(3):
                ticks.append(number)
                await asyncio.sleep(0)
            release.set()

        blocked = asyncio.ensure_future(run_blocking(lambda: release.wait(5)))
        await ticker()

        self.assertTrue(await blocked)
        self.assertEqual(ticks, [0, 1, 2])

    async def test_raises_what_the_function_raises(self):
        def fail():
            raise ValueError("boom")

        with self.assertRaisesRegex(ValueError, "boom"):
            await run_blocking(fail)

    async def test_passes_the_callers_context_variables_on(self):
        REQUEST_ID.set("req-1")

        seen = await run_blocking(REQUEST_ID.get)

        self.assertEqual(seen, "req-1")


class IterateBlockingTests(unittest.IsolatedAsyncioTestCase):
    async def test_produces_one_item_per_request_and_ends_with_the_iterator(self):
        produced = []

        def source():
            for number in range(3):
                produced.append(number)
                yield number

        stream = iterate_blocking(source())
        self.assertEqual(produced, [])

        first = await stream.__anext__()

        self.assertEqual((first, produced), (0, [0]))
        self.assertEqual([item async for item in stream], [1, 2])
        self.assertEqual(produced, [0, 1, 2])

    async def test_closes_the_iterator_when_the_consumer_stops_early(self):
        closed = []

        def source():
            try:
                yield 1
                yield 2
            finally:
                closed.append(True)

        stream = iterate_blocking(source())
        self.assertEqual(await stream.__anext__(), 1)
        await stream.aclose()

        self.assertEqual(closed, [True])

    async def test_raises_an_error_of_the_iterator_where_the_item_is_awaited(self):
        def source():
            yield 1
            raise ValueError("stream broke")

        stream = iterate_blocking(source())
        self.assertEqual(await stream.__anext__(), 1)

        with self.assertRaisesRegex(ValueError, "stream broke"):
            await stream.__anext__()


class PaginateAsyncTests(unittest.IsolatedAsyncioTestCase):
    async def test_yields_every_item_page_by_page_and_fetches_lazily(self):
        pages = {"": ([1, 2], "b"), "b": ([3], "c"), "c": ([], None)}
        fetched = []

        async def fetch(cursor):
            fetched.append(cursor)
            return pages[cursor]

        stream = paginate_async("", fetch, lambda page: page[0], lambda cursor, page, found: page[1])
        self.assertEqual(fetched, [])
        self.assertEqual(await stream.__anext__(), 1)
        self.assertEqual(await stream.__anext__(), 2)
        self.assertEqual(fetched, [""])

        self.assertEqual([item async for item in stream], [3])
        self.assertEqual(fetched, ["", "b", "c"])

    async def test_ends_with_the_error_of_a_page(self):
        async def fetch(page):
            if page == 2:
                raise ValueError("page 2 failed")
            return page

        stream = paginate_async(1, fetch, lambda page: [page], lambda page, found, items: page + 1)
        self.assertEqual(await stream.__anext__(), 1)

        with self.assertRaisesRegex(ValueError, "page 2 failed"):
            await stream.__anext__()


class WaitUntilAsyncTests(unittest.IsolatedAsyncioTestCase):
    async def test_polls_on_the_clock_until_done_and_returns_a_done_result_without_polling(self):
        clock = FakeClock(0)
        states = ["running", "running", "done"]
        polled = []

        async def poll(current):
            polled.append(current)
            return states.pop(0)

        result = await wait_until_async("pending", poll, lambda current: current == "done", clock, 500, 10000)

        async def never(current):
            raise AssertionError("polled")

        immediate = await wait_until_async("done", never, lambda current: current == "done", clock, 500, 10000)

        self.assertEqual((result, polled, clock.now(), immediate), ("done", ["pending", "running", "running"], 1500, "done"))

    async def test_fails_with_wait_timeout_when_the_next_poll_would_pass_the_deadline(self):
        clock = FakeClock(0)
        polls = []

        async def poll(current):
            polls.append(current)
            return "running %d" % len(polls)

        with self.assertRaises(WaitTimeoutError) as caught:
            await wait_until_async("pending", poll, lambda current: False, clock, 400, 1000)

        self.assertEqual((str(caught.exception), caught.exception.last, clock.now()), ("the work did not finish within 1000 ms", "running 2", 800))

    async def test_waits_on_the_event_loop_when_the_clock_is_the_system_clock(self):
        ticks = []
        states = ["running", "done"]

        async def poll(current):
            return states.pop(0)

        async def ticker():
            while len(ticks) < 3:
                ticks.append(True)
                await asyncio.sleep(0.005)

        waiting = asyncio.ensure_future(wait_until_async("pending", poll, lambda current: current == "done", SystemClock(), 60, 5000))
        await ticker()

        self.assertEqual(await waiting, "done")
        self.assertEqual(len(ticks), 3)


GET = OperationSpec(name="get", method="GET", path="/things/{id}", params=(ParamSpec("id", "path"),), result="json")


class CallAsyncTests(unittest.IsolatedAsyncioTestCase):
    async def test_sends_the_operation_through_the_blocking_transport_on_a_worker_thread(self):
        threads = []

        def transport(request, options):
            threads.append(threading.get_ident())
            return HttpResponse(200, (), json.dumps({"url": request.url}).encode("utf-8"))

        clock = FakeClock(0)
        runtime = ClientRuntime(base_url="https://api.test", transport=transport, clock=clock, state=State(clock), sdk=SdkInfo("t", "1", "python"))

        result = await call_async(runtime, GET, {"id": "a b"})

        self.assertEqual(result.data, {"url": "https://api.test/things/a%20b"})
        self.assertNotEqual(threads, [threading.get_ident()])
        self.assertEqual(len(threads), 1)

    async def test_cancelling_the_task_ends_a_retry_wait_and_sends_no_further_attempt(self):
        attempts = []
        sent = threading.Event()

        def transport(request, options):
            attempts.append(1)
            sent.set()
            return HttpResponse(503, (), b"")

        runtime = ClientRuntime(base_url="https://api.test", transport=transport, clock=SystemClock(), state=State(SystemClock()), retry=RetryPolicy(max_retries=3, initial_delay_ms=60000, max_delay_ms=60000, jitter=False))
        task = asyncio.ensure_future(call_async(runtime, GET, {"id": "x"}))
        await run_blocking(sent.wait, 5)
        started = time.time()
        task.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await task
        await asyncio.sleep(0.2)

        self.assertEqual(len(attempts), 1)
        self.assertTrue(time.time() - started < 5)


def _bearer(request, call_next, ctx):
    return call_next(request.with_header("authorization", "Bearer " + ctx.config["token"]))


class CredentialTests(unittest.IsolatedAsyncioTestCase):
    def _runtime(self, token, seen):
        def transport(request, options):
            seen.append(request)
            return HttpResponse(204, (), b"")

        clock = FakeClock(0)
        return ClientRuntime(base_url="https://api.test", transport=transport, clock=clock, state=State(clock), middleware=(entry("bearer", _bearer, {"token": token}, ("token",)),))

    async def test_a_coroutine_provider_is_awaited_on_the_event_loop(self):
        seen = []
        loop_thread = threading.get_ident()
        awaited_on = []

        async def provider():
            awaited_on.append(threading.get_ident())
            return "fresh"

        await call_async(self._runtime(provider, seen), OperationSpec(name="op", method="GET", path="/p"), {})

        self.assertEqual(seen[0].header("authorization"), "Bearer fresh")
        self.assertEqual(awaited_on, [loop_thread])

    async def test_a_plain_function_provider_runs_off_the_event_loop(self):
        seen = []
        threads = []

        def provider():
            threads.append(threading.get_ident())
            return "plain"

        await call_async(self._runtime(provider, seen), OperationSpec(name="op", method="GET", path="/p"), {})

        self.assertEqual(seen[0].header("authorization"), "Bearer plain")
        self.assertNotEqual(threads, [threading.get_ident()])

    async def test_a_failing_provider_fails_the_call_without_naming_the_secret(self):
        async def provider():
            raise ValueError("s3cret-value")

        with self.assertRaises(CredentialError) as caught:
            await call_async(self._runtime(provider, []), OperationSpec(name="op", method="GET", path="/p"), {})

        self.assertIn("token of middleware bearer", str(caught.exception))
        self.assertNotIn("s3cret-value", str(caught.exception))

    async def test_text_needs_no_provider(self):
        seen = []

        await call_async(self._runtime("abc", seen), OperationSpec(name="op", method="GET", path="/p"), {})

        self.assertEqual(seen[0].header("authorization"), "Bearer abc")


if __name__ == "__main__":
    unittest.main()
