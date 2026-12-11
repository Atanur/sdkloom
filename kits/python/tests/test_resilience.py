# @requirement SDKL-HTTP-014
# @requirement SDKL-RETRY-001
# @requirement SDKL-RETRY-002
# @requirement SDKL-RETRY-003
# @requirement SDKL-ERR-004
# @requirement SDKL-CALL-001
# @requirement SDKL-LIFE-002
from __future__ import absolute_import, division, unicode_literals

import threading
import unittest

import support  # noqa: E402,F401 - puts the kit on the path

from sdkloom_runtime.client import CallOptions, ClientRuntime, OperationSpec, call_operation, entry  # noqa: E402
from sdkloom_runtime.context import State  # noqa: E402
from sdkloom_runtime.errors import ApiError, TransportError  # noqa: E402
from sdkloom_runtime.http import HttpRequest, HttpResponse  # noqa: E402
from sdkloom_runtime.resilience import RetryPolicy, backoff_ms, follow_redirects, may_repeat, retry_after_ms, send_with_retries  # noqa: E402


class Clock(object):
    """Epoch milliseconds that only move when somebody sleeps."""

    def __init__(self, now=1445412480000):
        self.value = now
        self.sleeps = []

    def now(self):
        return self.value

    def sleep(self, ms):
        self.sleeps.append(ms)
        self.value += ms


def response(status, headers=(), body=b""):
    return HttpResponse(status, tuple(headers), body)


def script(*outcomes):
    """A send function that gives the outcomes in order (the last repeats) and records what it was asked."""
    seen = []

    def send(request):
        seen.append(request)
        outcome = outcomes[min(len(seen), len(outcomes)) - 1]
        if isinstance(outcome, Exception):
            raise outcome
        return outcome

    send.seen = seen
    return send


def fast(**changes):
    values = dict(max_retries=3, initial_delay_ms=100, max_delay_ms=1000, jitter=False)
    values.update(changes)
    return RetryPolicy(**values)


GET = HttpRequest("GET", "https://api.test/items/1")
POST = HttpRequest("POST", "https://api.test/items", (("content-type", "application/json"),), b"{}")


class StatusTests(unittest.TestCase):
    def test_408_429_and_5xx_are_retryable_api_errors(self):
        flags = dict((status, ApiError(status, None, response(status)).retryable) for status in (400, 404, 408, 429, 500, 503, 599))

        self.assertEqual(flags, {400: False, 404: False, 408: True, 429: True, 500: True, 503: True, 599: True})

    def test_network_and_timeout_failures_are_retryable_and_a_cancellation_is_not(self):
        self.assertEqual([TransportError(reason).retryable for reason in ("network", "timeout", "cancelled")], [True, True, False])


class RetryTests(unittest.TestCase):
    def test_the_defaults_are_off(self):
        policy = RetryPolicy()

        self.assertEqual((policy.max_retries, policy.initial_delay_ms, policy.max_delay_ms, policy.jitter), (0, 500, 30000, True))
        self.assertEqual((policy.retry_non_idempotent, policy.idempotency_header, policy.auto_idempotency_key), (False, "Idempotency-Key", False))

    def test_a_503_is_retried_with_exponential_backoff_on_the_client_clock(self):
        clock = Clock()
        send = script(response(503), response(503), response(200))

        result = send_with_retries(send, GET, fast(), clock)

        self.assertEqual(result.status, 200)
        self.assertEqual(len(send.seen), 3)
        self.assertEqual(clock.sleeps, [100, 200])

    def test_the_backoff_is_capped_at_max_delay_ms(self):
        clock = Clock()

        send_with_retries(script(response(500)), GET, fast(max_retries=5, max_delay_ms=300), clock)

        self.assertEqual(clock.sleeps, [100, 200, 300, 300, 300])

    def test_jitter_takes_a_factor_between_half_and_one(self):
        delays = [backoff_ms(RetryPolicy(initial_delay_ms=1000, jitter=True), 1) for _ in range(200)]

        self.assertTrue(all(500 <= delay < 1000 for delay in delays), delays)
        self.assertTrue(len(set(delays)) > 1)

    def test_it_gives_up_after_max_retries_and_the_last_response_is_final(self):
        send = script(response(503))

        result = send_with_retries(send, GET, fast(max_retries=2), Clock())

        self.assertEqual((result.status, len(send.seen)), (503, 3))

    def test_it_is_off_by_default(self):
        send = script(response(503), response(200))

        self.assertEqual(send_with_retries(send, GET, RetryPolicy(), Clock()).status, 503)
        self.assertEqual(len(send.seen), 1)

    def test_a_client_error_is_final(self):
        send = script(response(404), response(200))

        self.assertEqual(send_with_retries(send, GET, fast(), Clock()).status, 404)
        self.assertEqual(len(send.seen), 1)

    def test_408_is_retried(self):
        self.assertEqual(send_with_retries(script(response(408), response(200)), GET, fast(), Clock()).status, 200)

    def test_network_and_timeout_failures_are_retried_and_the_last_one_is_raised(self):
        clock = Clock()
        send = script(TransportError("network"), TransportError("timeout"), response(200))
        self.assertEqual(send_with_retries(send, GET, fast(), clock).status, 200)

        failing = script(TransportError("network"))
        with self.assertRaises(TransportError) as caught:
            send_with_retries(failing, GET, fast(max_retries=1), clock)
        self.assertEqual(len(failing.seen), 2)
        self.assertEqual(caught.exception.reason, "network")

    def test_a_cancellation_is_never_retried(self):
        send = script(TransportError("cancelled"), response(200))

        with self.assertRaises(TransportError) as caught:
            send_with_retries(send, GET, fast(), Clock())

        self.assertEqual((caught.exception.reason, len(send.seen)), ("cancelled", 1))

    def test_other_errors_are_not_retried(self):
        send = script(ValueError("boom"), response(200))

        with self.assertRaises(ValueError):
            send_with_retries(send, GET, fast(), Clock())
        self.assertEqual(len(send.seen), 1)

    def test_a_post_without_a_key_is_not_repeated(self):
        send = script(response(503), response(200))

        self.assertEqual(send_with_retries(send, POST, fast(), Clock()).status, 503)
        self.assertEqual(len(send.seen), 1)

    def test_a_post_is_repeated_when_the_policy_allows_it_or_it_carries_a_key(self):
        self.assertEqual(send_with_retries(script(response(503), response(200)), POST, fast(retry_non_idempotent=True), Clock()).status, 200)
        keyed = POST.with_header("Idempotency-Key", "k1")
        self.assertTrue(may_repeat(keyed, fast()))
        self.assertEqual(send_with_retries(script(response(503), response(200)), keyed, fast(), Clock()).status, 200)

    def test_idempotent_methods_are_repeated(self):
        for method in ("GET", "HEAD", "OPTIONS", "PUT", "DELETE", "TRACE", "get"):
            self.assertTrue(may_repeat(HttpRequest(method, "https://api.test/"), fast()), method)
        for method in ("POST", "PATCH"):
            self.assertFalse(may_repeat(HttpRequest(method, "https://api.test/"), fast()), method)

    def test_an_auto_idempotency_key_is_the_same_on_every_attempt_and_only_for_post_and_patch(self):
        send = script(response(503), response(503), response(200))

        send_with_retries(send, POST, fast(auto_idempotency_key=True), Clock())
        keys = [request.header("idempotency-key") for request in send.seen]
        other = script(response(200))
        send_with_retries(other, GET, fast(auto_idempotency_key=True), Clock())

        self.assertEqual(len(keys), 3)
        self.assertEqual(len(set(keys)), 1)
        self.assertRegex(keys[0], r"^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$")
        self.assertIsNone(other.seen[0].header("idempotency-key"))

    def test_a_key_the_request_already_has_is_kept_and_the_header_name_is_the_policys(self):
        keyed = POST.with_header("Idempotency-Key", "mine")
        send = script(response(200))
        send_with_retries(send, keyed, fast(auto_idempotency_key=True), Clock())
        renamed = script(response(200))
        send_with_retries(renamed, POST, fast(auto_idempotency_key=True, idempotency_header="X-Request-Key"), Clock())

        self.assertEqual(send.seen[0].header("idempotency-key"), "mine")
        self.assertIsNotNone(renamed.seen[0].header("x-request-key"))

    def test_a_call_key_is_sent_in_the_policys_header_on_every_attempt(self):
        send = script(response(503), response(200))

        send_with_retries(send, POST, fast(), Clock(), "call-key")

        self.assertEqual([request.header("idempotency-key") for request in send.seen], ["call-key", "call-key"])

    def test_a_cancelled_call_stops_waiting_and_fails_as_cancelled(self):
        cancel = threading.Event()
        clock = Clock()
        send = script(response(503), response(200))
        cancel.set()

        with self.assertRaises(TransportError) as caught:
            send_with_retries(send, GET, fast(), clock, None, cancel)

        self.assertEqual((caught.exception.reason, len(send.seen), clock.sleeps), ("cancelled", 0, []))

    def test_cancelling_during_the_wait_ends_it_before_the_next_attempt(self):
        cancel = threading.Event()
        clock = Clock()
        original = clock.sleep

        def sleep_then_cancel(ms):
            original(ms)
            cancel.set()

        clock.sleep = sleep_then_cancel
        send = script(response(503), response(200))

        with self.assertRaises(TransportError) as caught:
            send_with_retries(send, GET, fast(), clock, None, cancel)

        self.assertEqual((caught.exception.reason, len(send.seen)), ("cancelled", 1))


class RetryAfterTests(unittest.TestCase):
    NOW = 1445412480000  # Wed, 21 Oct 2015 07:28:00 GMT

    def test_delta_seconds_replace_the_backoff_and_are_capped(self):
        self.assertEqual(retry_after_ms("2", self.NOW, 30000), 2000)
        self.assertEqual(retry_after_ms("0", self.NOW, 30000), 0)
        self.assertEqual(retry_after_ms(" 120 ", self.NOW, 30000), 30000)

    def test_an_http_date_is_compared_with_the_clock(self):
        self.assertEqual(retry_after_ms("Wed, 21 Oct 2015 07:28:05 GMT", self.NOW, 30000), 5000)
        self.assertEqual(retry_after_ms("Wed, 21 Oct 2015 07:27:00 GMT", self.NOW, 30000), 0)
        self.assertEqual(retry_after_ms("Thu, 22 Oct 2015 07:28:00 GMT", self.NOW, 30000), 30000)

    def test_an_unreadable_value_is_ignored(self):
        for value in (None, "", "soon", "-5", "1.5", "Wed, 99 Foo 2015 99:99:99 GMT"):
            self.assertIsNone(retry_after_ms(value, self.NOW, 30000), value)

    def test_the_wait_before_a_retry_is_the_retry_after_without_jitter(self):
        clock = Clock(self.NOW)
        send = script(response(429, [("Retry-After", "2")]), response(503, [("retry-after", "Wed, 21 Oct 2015 07:28:09 GMT")]), response(503, [("retry-after", "later")]), response(200))

        send_with_retries(send, GET, fast(jitter=True, initial_delay_ms=100, max_delay_ms=5000), clock)

        # 2 s; the date is 9 s after the clock's now (2 s later), 7 s, capped at 5 s; "later" is ignored: backoff 100 * 2^2 with jitter.
        self.assertEqual(clock.sleeps[:2], [2000, 5000])
        self.assertTrue(200 <= clock.sleeps[2] < 400)


class RedirectTests(unittest.TestCase):
    def follow(self, request, *answers, **options):
        send = script(*answers)
        result = follow_redirects(send, request, options.get("limit", 5))
        return result, send.seen

    def test_a_same_origin_redirect_is_followed_and_keeps_the_headers(self):
        request = HttpRequest("GET", "https://api.test/items/1", (("Authorization", "Bearer t"), ("x-stamp", "s")))

        result, seen = self.follow(request, response(302, [("Location", "/items/2")]), response(200))

        self.assertEqual(result.status, 200)
        self.assertEqual([r.url for r in seen], ["https://api.test/items/1", "https://api.test/items/2"])
        self.assertEqual((seen[1].header("authorization"), seen[1].header("x-stamp")), ("Bearer t", "s"))

    def test_location_is_resolved_against_the_request_url(self):
        request = HttpRequest("GET", "https://api.test/a/b/c?x=1")

        _, seen = self.follow(request, response(301, [("location", "../d")]), response(302, [("location", "//other.test/e")]), response(307, [("location", "https://api.test:8443/f?y=2")]), response(200))

        self.assertEqual([r.url for r in seen], ["https://api.test/a/b/c?x=1", "https://api.test/a/d", "https://other.test/e", "https://api.test:8443/f?y=2"])

    def test_cross_origin_strips_credentials_for_good(self):
        request = HttpRequest("GET", "https://a.test/x", (("authorization", "Bearer t"), ("COOKIE", "s=1"), ("Proxy-Authorization", "p"), ("x-keep", "1")))

        _, seen = self.follow(request, response(302, [("location", "https://b.test/y")]), response(302, [("location", "https://a.test/z")]), response(200))

        self.assertEqual(seen[0].header("authorization"), "Bearer t")
        for hop in seen[1:]:
            self.assertEqual([hop.header("authorization"), hop.header("cookie"), hop.header("proxy-authorization"), hop.header("x-keep")], [None, None, None, "1"])

    def test_a_different_port_or_scheme_is_a_different_origin_and_the_default_port_is_not(self):
        request = HttpRequest("GET", "https://A.test/x", (("authorization", "t"),))

        _, same = self.follow(request, response(302, [("location", "https://a.test:443/y")]), response(200))
        _, other = self.follow(request, response(302, [("location", "https://a.test:444/y")]), response(200))

        self.assertEqual(same[1].header("authorization"), "t")
        self.assertIsNone(other[1].header("authorization"))

    def test_https_is_never_redirected_to_http(self):
        result, seen = self.follow(HttpRequest("GET", "https://api.test/x"), response(302, [("location", "http://api.test/y")]), response(200))

        self.assertEqual((result.status, len(seen)), (302, 1))

    def test_http_may_be_redirected_to_https_and_other_schemes_are_not_followed(self):
        up, seen = self.follow(HttpRequest("GET", "http://api.test/x"), response(301, [("location", "https://api.test/y")]), response(200))
        odd, _ = self.follow(HttpRequest("GET", "http://api.test/x"), response(302, [("location", "ftp://api.test/y")]), response(200))

        self.assertEqual((up.status, len(seen), odd.status), (200, 2, 302))

    def test_303_becomes_a_get_without_a_body(self):
        request = HttpRequest("POST", "https://api.test/x", (("content-type", "application/json"), ("Content-Length", "2"), ("x-a", "1")), b"{}")

        _, seen = self.follow(request, response(303, [("location", "/y")]), response(200))

        self.assertEqual((seen[1].method, seen[1].body), ("GET", None))
        self.assertEqual([seen[1].header("content-type"), seen[1].header("content-length"), seen[1].header("x-a")], [None, None, "1"])

    def test_301_and_302_turn_other_methods_into_get_but_keep_get_and_head(self):
        for status in (301, 302):
            _, seen = self.follow(HttpRequest("PUT", "https://api.test/x", (), b"1"), response(status, [("location", "/y")]), response(200))
            self.assertEqual((seen[1].method, seen[1].body), ("GET", None), status)
            _, seen = self.follow(HttpRequest("HEAD", "https://api.test/x"), response(status, [("location", "/y")]), response(200))
            self.assertEqual(seen[1].method, "HEAD", status)

    def test_307_and_308_keep_the_method_and_the_body(self):
        for status in (307, 308):
            request = HttpRequest("POST", "https://api.test/x", (("content-type", "text/plain"),), b"hi")
            _, seen = self.follow(request, response(status, [("location", "/y")]), response(200))
            self.assertEqual((seen[1].method, seen[1].body, seen[1].header("content-type")), ("POST", b"hi", "text/plain"), status)

    def test_the_limit_ends_with_the_last_redirect_as_the_answer(self):
        result, seen = self.follow(HttpRequest("GET", "https://api.test/x"), response(302, [("location", "/loop")]), limit=2)

        self.assertEqual((result.status, len(seen)), (302, 3))

    def test_zero_turns_following_off_and_a_missing_location_ends_it(self):
        off, seen = self.follow(HttpRequest("GET", "https://api.test/x"), response(302, [("location", "/y")]), limit=0)
        bare, seen_bare = self.follow(HttpRequest("GET", "https://api.test/x"), response(302), response(200))
        other, _ = self.follow(HttpRequest("GET", "https://api.test/x"), response(304, [("location", "/y")]), response(200))

        self.assertEqual((off.status, len(seen), bare.status, len(seen_bare), other.status), (302, 1, 302, 1, 304))


class CallTests(unittest.TestCase):
    SPEC = OperationSpec(name="op", method="GET", path="/op", result="text")

    def runtime(self, send, clock=None, **overrides):
        clock = clock or Clock()
        values = dict(base_url="https://api.test", transport=send, clock=clock, state=State(clock), timeout_ms=30000)
        values.update(overrides)
        return ClientRuntime(**values)

    def transport(self, *outcomes):
        inner = script(*outcomes)
        calls = []

        def send(request, options):
            calls.append(options)
            return inner(request)

        send.seen = inner.seen
        send.options = calls
        return send

    def test_retries_are_off_unless_the_client_or_the_call_turns_them_on(self):
        send = self.transport(response(503), response(200, body=b"ok"))
        with self.assertRaises(ApiError):
            call_operation(self.runtime(send), self.SPEC, {})
        self.assertEqual(len(send.seen), 1)

        send = self.transport(response(503), response(200, body=b"ok"))
        self.assertEqual(call_operation(self.runtime(send, retry=fast()), self.SPEC, {}).data, "ok")
        self.assertEqual(len(send.seen), 2)

    def test_a_call_policy_replaces_the_clients(self):
        send = self.transport(response(503), response(200, body=b"ok"))
        with self.assertRaises(ApiError):
            call_operation(self.runtime(send, retry=fast()), self.SPEC, {}, CallOptions(retry=RetryPolicy()))
        self.assertEqual(len(send.seen), 1)

        send = self.transport(response(503), response(200, body=b"ok"))
        self.assertEqual(call_operation(self.runtime(send), self.SPEC, {}, CallOptions(retry=fast())).data, "ok")

    def test_middleware_runs_once_and_every_attempt_is_observed(self):
        stamps, events = [], []

        def stamp(request, call_next, ctx):
            stamps.append(1)
            return call_next(request.with_header("x-stamp", "s"))

        send = self.transport(response(503), response(503), response(200, body=b"ok"))
        runtime = self.runtime(send, retry=fast(), middleware=(entry("stamp", stamp, {}),), listeners=(lambda name, fields: events.append((name, fields.get("attempt"))),))

        call_operation(runtime, self.SPEC, {})

        self.assertEqual(len(stamps), 1)
        self.assertEqual([r.header("x-stamp") for r in send.seen], ["s", "s", "s"])
        self.assertEqual([item for item in events if item[0] in ("request.retry", "request.end")], [("request.retry", 2), ("request.retry", 3), ("request.end", 3)])

    def test_redirects_are_followed_inside_one_attempt_and_max_redirects_applies(self):
        events = []
        send = self.transport(response(302, [("location", "/next")]), response(200, body=b"ok"))
        runtime = self.runtime(send, retry=fast(), listeners=(lambda name, fields: events.append(name),))

        self.assertEqual(call_operation(runtime, self.SPEC, {}).data, "ok")
        self.assertEqual([r.url for r in send.seen], ["https://api.test/op", "https://api.test/next"])
        self.assertNotIn("request.retry", events)

        send = self.transport(response(302, [("location", "/next")]), response(200, body=b"ok"))
        with self.assertRaises(ApiError) as caught:
            call_operation(self.runtime(send, max_redirects=0), self.SPEC, {})
        self.assertEqual(caught.exception.status, 302)

    def test_the_call_idempotency_key_and_timeout_reach_the_transport_and_middleware(self):
        seen = []

        def spy(request, call_next, ctx):
            seen.append(ctx.timeout_ms)
            return call_next(request)

        spec = OperationSpec(name="make", method="POST", path="/make", result="text")
        send = self.transport(response(503), response(200, body=b"ok"))
        runtime = self.runtime(send, retry=fast(), middleware=(entry("spy", spy, {}),))

        call_operation(runtime, spec, {}, CallOptions(idempotency_key="k9", timeout_ms=1234))
        call_operation(self.runtime(self.transport(response(200)), middleware=(entry("spy", spy, {}),)), spec, {})

        self.assertEqual([r.header("idempotency-key") for r in send.seen], ["k9", "k9"])
        self.assertEqual([o.timeout_ms for o in send.options], [1234, 1234])
        self.assertEqual(seen, [1234, None])

    def test_a_per_call_timeout_bounds_each_attempt(self):
        send = self.transport(TransportError("timeout"), response(200, body=b"ok"))

        call_operation(self.runtime(send, retry=fast()), self.SPEC, {}, CallOptions(timeout_ms=50))

        self.assertEqual([o.timeout_ms for o in send.options], [50, 50])


if __name__ == "__main__":
    unittest.main()
