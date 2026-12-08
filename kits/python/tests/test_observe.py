# @requirement SDKL-OBS-001
# @requirement SDKL-OBS-002
# @requirement SDKL-OBS-003
# @requirement SDKL-ERR-002
from __future__ import absolute_import, division, unicode_literals

import unittest

import support  # noqa: E402,F401 - puts the kit on the path

from sdkloom_runtime.client import CallOptions, ClientRuntime, OperationSpec, ParamSpec, call_operation, entry  # noqa: E402
from sdkloom_runtime.context import State  # noqa: E402
from sdkloom_runtime.errors import ApiError, request_id_of  # noqa: E402
from sdkloom_runtime.http import HttpResponse  # noqa: E402
from sdkloom_runtime.observe import (  # noqa: E402
    Span,
    Tracer,
    format_traceparent,
    log_listener,
    new_span_id,
    new_trace_id,
    new_traceparent,
    parse_traceparent,
    safe_url,
)

GET = OperationSpec("getOrder", "GET", "/orders/{id}", params=(ParamSpec("id", "path"), ParamSpec("key", "query")), result="json")
TRACE_ID = "0af7651916cd43dd8448eb211c80319c"
SPAN_ID = "b7ad6b7169203331"


class Clock(object):
    def __init__(self):
        self.value = 0

    def now(self):
        return self.value

    def sleep(self, ms):
        pass


def respond(status, headers=()):
    return HttpResponse(status, tuple(headers), b"{}")


def runtime(transport, events, clock=None, **overrides):
    clock = clock or Clock()
    values = dict(base_url="https://api.test/v1", transport=transport, clock=clock, state=State(clock), listeners=[lambda name, fields: events.append((name, fields))])
    values.update(overrides)
    return ClientRuntime(**values)


class LifecycleTest(unittest.TestCase):
    def test_a_successful_call_reports_start_and_end_with_request_id_and_duration(self):
        events = []
        clock = Clock()

        def transport(request, options):
            clock.value = 42
            return respond(200, [("X-Amzn-RequestId", "amz-1")])

        call_operation(runtime(transport, events, clock), GET, {"id": "o1", "key": "secret"})
        base = {"operation": "getOrder", "method": "GET", "path": "/orders/{id}", "url": "https://api.test/v1/orders/o1"}
        start = dict(base, attempt=1)
        end = dict(base, attempt=1, status=200, requestId="amz-1", durationMs=42)
        self.assertEqual(events, [("request.start", start), ("request.end", end)])

    def test_a_non_2xx_response_reports_request_error(self):
        events = []
        with self.assertRaises(ApiError) as raised:
            call_operation(runtime(lambda request, options: respond(503, [("request-id", "r-9")]), events), GET, {"id": "o1"})
        self.assertEqual(str(raised.exception), "ApiError: HTTP 503 (request id r-9)")
        self.assertEqual([name for name, _ in events], ["request.start", "request.error"])
        fields = events[1][1]
        self.assertEqual((fields["status"], fields["requestId"], fields["error"]), (503, "r-9", "ApiError: HTTP 503 (request id r-9)"))

    def test_a_transport_failure_reports_request_error_without_a_status(self):
        events = []

        def transport(request, options):
            raise IOError("socket closed")

        with self.assertRaises(IOError):
            call_operation(runtime(transport, events), GET, {"id": "o1"})
        self.assertEqual([name for name, _ in events], ["request.start", "request.error"])
        self.assertEqual(events[1][1]["error"], "socket closed")
        self.assertNotIn("status", events[1][1])

    def test_every_further_attempt_reports_request_retry_and_ctx_send_is_no_attempt(self):
        events = []
        calls = []

        def transport(request, options):
            if request.header("x-token") is not None:
                return respond(200)
            calls.append(1)
            if len(calls) == 1:
                raise IOError("reset")
            return respond(500 if len(calls) == 2 else 200)

        def retry(request, call_next, ctx):
            ctx.send(request.with_header("x-token", "1"))
            for _ in range(3):
                try:
                    response = call_next(request)
                    if response.status < 500:
                        return response
                except IOError:
                    pass
            raise RuntimeError("gave up")

        call_operation(runtime(transport, events, middleware=[entry("retry", retry, {})]), GET, {"id": "o1"})
        retries = [fields for name, fields in events if name == "request.retry"]
        self.assertEqual([fields["attempt"] for fields in retries], [2, 3])
        self.assertEqual(retries[0]["error"], "reset")
        self.assertEqual(retries[1]["status"], 500)
        self.assertEqual(events[-1][1]["attempt"], 3)

    def test_a_listener_that_raises_never_breaks_the_call(self):
        seen = []

        def broken(name, fields):
            raise RuntimeError("boom")

        call_operation(runtime(lambda request, options: respond(200), [], listeners=[broken, lambda name, fields: seen.append(name)]), GET, {"id": "o1"})
        self.assertEqual(seen, ["request.start", "sdkloom.listener_error", "request.end", "sdkloom.listener_error"])


class ListenersTest(unittest.TestCase):
    def test_every_listener_hears_every_event_in_order(self):
        first, second = [], []
        listeners = [lambda name, fields: first.append(name), lambda name, fields: second.append(name)]
        call_operation(runtime(lambda request, options: respond(200), [], listeners=listeners), GET, {"id": "o1"})
        self.assertEqual(first, ["request.start", "request.end"])
        self.assertEqual(second, first)


class RecordingTracer(Tracer):
    def __init__(self, traceparent=None, fail_start=False, fail_end=False):
        self.traceparent = traceparent
        self.fail_start = fail_start
        self.fail_end = fail_end
        self.started = []
        self.ended = []

    def start_span(self, name, attributes):
        if self.fail_start:
            raise RuntimeError("no collector")
        self.started.append((name, attributes))
        tracer = self

        class Recorded(Span):
            traceparent = tracer.traceparent

            def end(self, result):
                if tracer.fail_end:
                    raise RuntimeError("end failed")
                tracer.ended.append(result)

        return Recorded()


class TracerTest(unittest.TestCase):
    def test_the_span_traceparent_is_sent_and_the_span_ends_with_the_result(self):
        sent = []
        tracer = RecordingTracer(format_traceparent(TRACE_ID, SPAN_ID))

        def transport(request, options):
            sent.append(request.header("traceparent"))
            return respond(200)

        call_operation(runtime(transport, [], tracer=tracer), GET, {"id": "o1", "key": "secret"})
        self.assertEqual(sent, ["00-" + TRACE_ID + "-" + SPAN_ID + "-01"])
        self.assertEqual(tracer.started, [("GET /orders/{id}", {"http.request.method": "GET", "url.full": "https://api.test/v1/orders/o1", "sdkloom.operation": "getOrder", "sdkloom.path": "/orders/{id}"})])
        result = tracer.ended[0]
        self.assertEqual((result.status, result.attempts, result.duration_ms, result.error), (200, 1, 0, None))

    def test_a_failed_call_ends_the_span_with_the_error(self):
        tracer = RecordingTracer()
        with self.assertRaises(ApiError):
            call_operation(runtime(lambda request, options: respond(404, [("x-request-id", "r1")]), [], tracer=tracer), GET, {"id": "o1"})
        result = tracer.ended[0]
        self.assertEqual((result.status, result.request_id, result.error), (404, "r1", "ApiError: HTTP 404 (request id r1)"))

    def test_a_traceparent_the_caller_set_is_kept(self):
        sent = []
        mine = "00-11111111111111111111111111111111-2222222222222222-00"

        def transport(request, options):
            sent.append(request.header("traceparent"))
            return respond(200)

        call_operation(runtime(transport, [], tracer=RecordingTracer(new_traceparent())), GET, {"id": "o1"}, CallOptions(headers={"traceparent": mine}))
        self.assertEqual(sent, [mine])

    def test_a_tracer_that_raises_never_breaks_the_call(self):
        events = []
        call_operation(runtime(lambda request, options: respond(200), events, tracer=RecordingTracer(fail_start=True)), GET, {"id": "o1"})
        call_operation(runtime(lambda request, options: respond(200), events, tracer=RecordingTracer(fail_end=True)), GET, {"id": "o1"})
        reported = [fields for name, fields in events if name == "sdkloom.listener_error"]
        self.assertEqual(reported, [{"event": "tracer.start_span", "error": "no collector"}, {"event": "tracer.end", "error": "end failed"}])


class TraceparentTest(unittest.TestCase):
    def test_format_and_parse(self):
        self.assertEqual(format_traceparent(TRACE_ID, SPAN_ID, False), "00-" + TRACE_ID + "-" + SPAN_ID + "-00")
        parsed = parse_traceparent("00-" + TRACE_ID + "-" + SPAN_ID + "-01")
        self.assertEqual((parsed.trace_id, parsed.span_id, parsed.sampled), (TRACE_ID, SPAN_ID, True))
        self.assertFalse(parse_traceparent("00-" + TRACE_ID + "-" + SPAN_ID + "-00").sampled)
        self.assertIsNotNone(parse_traceparent("01-" + TRACE_ID + "-" + SPAN_ID + "-01-extra"))

    def test_malformed_values_are_refused(self):
        bad = [
            "",
            "garbage",
            "ff-" + TRACE_ID + "-" + SPAN_ID + "-01",
            "00-" + TRACE_ID + "-" + SPAN_ID + "-01-extra",
            "00-" + "0" * 32 + "-" + SPAN_ID + "-01",
            "00-" + TRACE_ID + "-" + "0" * 16 + "-01",
            "00-" + TRACE_ID.upper() + "-" + SPAN_ID + "-01",
            "00-" + TRACE_ID[:30] + "-" + SPAN_ID + "-01",
            "00-" + TRACE_ID + "-" + SPAN_ID + "-1",
        ]
        for value in bad:
            self.assertIsNone(parse_traceparent(value), value)
        with self.assertRaisesRegex(ValueError, "trace id"):
            format_traceparent("zz", SPAN_ID)
        with self.assertRaisesRegex(ValueError, "span id"):
            format_traceparent(TRACE_ID, "0" * 16)

    def test_random_ids(self):
        self.assertEqual(len(new_trace_id()), 32)
        self.assertEqual(len(new_span_id()), 16)
        self.assertNotEqual(new_trace_id(), new_trace_id())
        self.assertIsNotNone(parse_traceparent(new_traceparent()))

    def test_urls_lose_query_and_fragment(self):
        self.assertEqual(safe_url("https://a.test/x?key=secret#top"), "https://a.test/x")
        self.assertEqual(safe_url("https://a.test/x"), "https://a.test/x")

    def test_log_listener_maps_events_to_levels(self):
        lines = []
        listener = log_listener(lambda level, name, fields: lines.append(level + " " + name))
        for name in ("request.start", "request.retry", "request.error", "request.end"):
            listener(name, {})
        self.assertEqual(lines, ["info request.start", "warn request.retry", "error request.error", "info request.end"])


class RequestIdTest(unittest.TestCase):
    def test_the_first_of_the_three_headers_wins_in_any_letter_case(self):
        self.assertEqual(request_id_of(respond(500, [("X-Amzn-RequestId", "c"), ("Request-Id", "b"), ("X-Request-ID", "a")])), "a")
        self.assertEqual(request_id_of(respond(500, [("X-Amzn-RequestId", "c"), ("Request-Id", "b")])), "b")
        self.assertEqual(request_id_of(respond(500, [("x-amzn-requestid", "c")])), "c")
        self.assertEqual(request_id_of(respond(500, [("x-request-id", ""), ("request-id", "b")])), "b")
        self.assertIsNone(request_id_of(respond(500)))
        self.assertEqual(str(ApiError(500, None, respond(500))), "ApiError: HTTP 500")
        self.assertEqual(str(ApiError(404, None, respond(404, [("x-request-id", "r1")]), "NotFound")), "NotFound: HTTP 404 (request id r1)")


if __name__ == "__main__":
    unittest.main()
