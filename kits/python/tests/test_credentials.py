# @requirement SDKL-PIPE-001
# @requirement SDKL-PIPE-002
from __future__ import absolute_import, division, unicode_literals

import threading
import unittest

import support  # noqa: F401 - puts the kit on the path

from sdkloom_runtime.client import ClientRuntime, OperationSpec, call_operation, entry
from sdkloom_runtime.credentials import CredentialError
from sdkloom_runtime.context import State
from sdkloom_runtime.http import HttpResponse


class Clock(object):
    def __init__(self):
        self.value = 0

    def now(self):
        return self.value

    def sleep(self, ms):
        self.value += ms


def ok(request, options):
    return HttpResponse(204, (), b"")


def bearer(request, call_next, ctx):
    return call_next(request.with_header("authorization", "Bearer " + ctx.config["token"]))


def mark(name):
    def run(request, call_next, ctx):
        return call_next(request.with_header("x-" + name, "1"))

    return run


def make(transport=ok, **overrides):
    clock = Clock()
    values = dict(base_url="https://api.test", transport=transport, clock=clock, state=State(clock))
    values.update(overrides)
    return ClientRuntime(**values)


def spy(seen):
    return lambda request, options: seen.append(request) or ok(request, options)


class StateTests(unittest.TestCase):
    def test_set_if_absent_stores_only_when_the_key_is_absent_or_expired(self):
        clock = Clock()
        state = State(clock)

        self.assertTrue(state.set_if_absent("lease", "a", ttl_ms=100))
        self.assertFalse(state.set_if_absent("lease", "b"))
        self.assertEqual(state.get("lease"), "a")
        clock.value = 100
        self.assertTrue(state.set_if_absent("lease", "c"))
        self.assertEqual(state.get("lease"), "c")

    def test_delete_if_removes_only_the_expected_text(self):
        state = State(Clock())
        state.set("lease", "mine")
        state.set("number", 1)

        state.delete_if("lease", "other")
        self.assertEqual(state.get("lease"), "mine")
        state.delete_if("number", "1")
        self.assertEqual(state.get("number"), 1)
        state.delete_if("lease", "mine")
        self.assertIsNone(state.get("lease"))
        state.delete_if("missing", "x")

    def test_exactly_one_of_many_threads_wins_set_if_absent(self):
        state = State(Clock())
        wins = []

        def work(index):
            if state.set_if_absent("lease", index):
                wins.append(index)

        threads = [threading.Thread(target=work, args=(index,)) for index in range(16)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()

        self.assertEqual(len(wins), 1)
        self.assertEqual(state.get("lease"), wins[0])


class SkipTests(unittest.TestCase):
    def test_an_operation_leaves_out_the_sdk_wide_middleware_it_skips(self):
        seen = []
        wide = (entry("auth", mark("auth"), {}), entry("trace", mark("trace"), {}))
        spec = OperationSpec(name="public", method="GET", path="/p", skip=("auth",))

        call_operation(make(spy(seen), middleware=wide), spec, {})
        call_operation(make(spy(seen), middleware=wide), OperationSpec(name="all", method="GET", path="/p"), {})

        self.assertEqual([item.header("x-auth") for item in seen], [None, "1"])
        self.assertEqual([item.header("x-trace") for item in seen], ["1", "1"])

    def test_skip_leaves_operation_level_and_user_middleware_alone(self):
        seen = []
        spec = OperationSpec(name="op", method="GET", path="/p", use=("auth",), skip=("auth",))
        runtime = make(spy(seen), registry={"auth": entry("auth", mark("auth"), {})}, user_middleware=(entry("auth", mark("user"), {}),))

        call_operation(runtime, spec, {})

        self.assertEqual((seen[0].header("x-auth"), seen[0].header("x-user")), ("1", "1"))


class CredentialTests(unittest.TestCase):
    def test_text_is_handed_to_the_middleware_as_is(self):
        seen = []
        wide = (entry("bearer", bearer, {"token": "abc"}, ("token",)),)

        call_operation(make(spy(seen), middleware=wide), OperationSpec(name="op", method="GET", path="/p"), {})

        self.assertEqual(seen[0].header("authorization"), "Bearer abc")

    def test_a_provider_is_called_before_every_request(self):
        seen = []
        tokens = iter(["one", "two"])
        wide = (entry("bearer", bearer, {"token": lambda: next(tokens)}, ("token",)),)
        runtime = make(spy(seen), middleware=wide)
        spec = OperationSpec(name="op", method="GET", path="/p")

        call_operation(runtime, spec, {})
        call_operation(runtime, spec, {})

        self.assertEqual([item.header("authorization") for item in seen], ["Bearer one", "Bearer two"])

    def test_a_skipped_middleware_does_not_call_its_provider(self):
        calls = []
        wide = (entry("bearer", bearer, {"token": lambda: calls.append(1) or "x"}, ("token",)),)

        call_operation(make(middleware=wide), OperationSpec(name="op", method="GET", path="/p", skip=("bearer",)), {})

        self.assertEqual(calls, [])

    def test_a_failing_provider_fails_the_call_naming_the_middleware_and_field_not_the_secret(self):
        def provider():
            raise ValueError("s3cret-value")

        wide = (entry("bearer", bearer, {"token": provider}, ("token",)),)

        with self.assertRaises(CredentialError) as caught:
            call_operation(make(middleware=wide), OperationSpec(name="op", method="GET", path="/p"), {})

        message = str(caught.exception)
        self.assertIn("bearer", message)
        self.assertIn("token", message)
        self.assertNotIn("s3cret-value", message)
        self.assertEqual((caught.exception.middleware, caught.exception.field), ("bearer", "token"))

    def test_a_provider_that_returns_no_text_fails_the_call(self):
        wide = (entry("bearer", bearer, {"token": lambda: 42}, ("token",)),)

        with self.assertRaisesRegex(CredentialError, "token of middleware bearer"):
            call_operation(make(middleware=wide), OperationSpec(name="op", method="GET", path="/p"), {})

    def test_an_awaitable_from_a_provider_is_refused_by_the_blocking_client(self):
        class Later(object):
            def __await__(self):
                yield

        wide = (entry("bearer", bearer, {"token": lambda: Later()}, ("token",)),)

        with self.assertRaisesRegex(CredentialError, "awaitable"):
            call_operation(make(middleware=wide), OperationSpec(name="op", method="GET", path="/p"), {})

    def test_the_entry_does_not_show_its_configuration(self):
        item = entry("bearer", bearer, {"token": "s3cret-value"}, ("token",))

        self.assertNotIn("s3cret-value", repr(item))


if __name__ == "__main__":
    unittest.main()
