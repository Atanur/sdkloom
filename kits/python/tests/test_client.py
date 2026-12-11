# @requirement SDKL-ERR-001
# @requirement SDKL-VERSION-001
# @requirement SDKL-PIPE-001
# @requirement SDKL-PIPE-002
# @requirement SDKL-JSON-002
# @requirement SDKL-HTTP-007
# @requirement SDKL-HTTP-008
# @requirement SDKL-HTTP-009
# @requirement SDKL-HTTP-010
# @requirement SDKL-HTTP-012
# @requirement SDKL-HTTP-013
# @requirement SDKL-HTTP-014
from __future__ import absolute_import, division, unicode_literals

import json
import threading
import unittest

import support  # noqa: E402,F401 - puts the kit on the path

from sdkloom_runtime.compat import replace  # noqa: E402
from sdkloom_runtime.client import CallOptions, ClientRuntime, OperationSpec, ParamSpec, call_operation, entry  # noqa: E402
from sdkloom_runtime.context import SdkInfo, SystemClock, State  # noqa: E402
from sdkloom_runtime.errors import ApiError  # noqa: E402
from sdkloom_runtime.headers import HeaderSpec  # noqa: E402
from sdkloom_runtime.http import ArgumentError, HttpResponse, StreamBody, StreamConsumedError  # noqa: E402
from sdkloom_runtime.multipart import MultipartForm, MultipartPart, PartSpec  # noqa: E402
from sdkloom_runtime.models import DecodeError, as_object, as_string  # noqa: E402


class NotFoundError(ApiError):
    pass


class FixedClock:
    def __init__(self, now=0):
        self.value = now

    def now(self):
        return self.value

    def sleep(self, ms):
        self.value += ms


def decode_order(value, path):
    obj = as_object(value, path)
    return {"id": as_string(obj.get("id"), path + ".id"), "raw": obj}


GET_ORDER = OperationSpec(
    name="getOrder",
    method="GET",
    path="/orders/{id}",
    params=(ParamSpec("id", "path"), ParamSpec("expand", "query"), ParamSpec("x-trace", "header")),
    result="json",
    decode=decode_order,
    errors={404: lambda status, body, response: NotFoundError(status, body, response, "NotFound")},
)


def answer(status, value=None, headers=()):
    return HttpResponse(status, tuple(headers), b"" if value is None else json.dumps(value).encode("utf-8"))


def runtime(transport, **overrides):
    clock = FixedClock()
    values = dict(base_url="https://api.test/v1", transport=transport, clock=clock, state=State(clock), timeout_ms=30000)
    values.update(overrides)
    return ClientRuntime(**values)


class SdkInfoTests(unittest.TestCase):
    def test_middleware_learns_which_sdk_it_runs_in(self):
        seen = []

        def spy(request, call_next, ctx):
            seen.append(ctx.sdk)
            return call_next(request)

        spec = OperationSpec(name="op", method="GET", path="/op")
        ok = lambda request, options: answer(204)  # noqa: E731
        call_operation(runtime(ok, middleware=(entry("spy", spy, {}),), sdk=SdkInfo("acme-payments", "1.2.3", "python")), spec, {})
        call_operation(runtime(ok, middleware=(entry("spy", spy, {}),)), spec, {})

        self.assertEqual(seen, [SdkInfo("acme-payments", "1.2.3", "python"), SdkInfo("", "", "python")])


class CallTests(unittest.TestCase):
    def test_builds_the_request_and_decodes_the_result(self):
        seen = []

        def transport(request, options):
            seen.append(request)
            return answer(200, {"id": "o1"})

        result = call_operation(runtime(transport), GET_ORDER, {"id": "a b", "expand": ["x"], "x-trace": "t1"})

        self.assertEqual(result.data["id"], "o1")
        self.assertEqual(result.response.status, 200)
        self.assertEqual(seen[0].url, "https://api.test/v1/orders/a%20b?expand=x")
        self.assertEqual(seen[0].header("x-trace"), "t1")
        self.assertEqual(seen[0].header("accept"), "application/json")

    def test_header_values_are_written_like_the_other_languages(self):
        seen = []
        spec = OperationSpec(name="flag", method="GET", path="/flag", params=(ParamSpec("x-flag", "header"), ParamSpec("x-amount", "header"), ParamSpec("x-rate", "header")))
        call_operation(runtime(lambda request, options: seen.append(request) or answer(204)), spec, {"x-flag": True, "x-amount": 2.0, "x-rate": 0.5})

        self.assertEqual(seen[0].header("x-flag"), "true")
        self.assertEqual(seen[0].header("x-amount"), "2")
        self.assertEqual(seen[0].header("x-rate"), "0.5")

    def test_sends_a_json_body(self):
        seen = []
        spec = OperationSpec(name="createOrder", method="POST", path="/orders", body="json")
        call_operation(runtime(lambda request, options: seen.append(request) or answer(204)), spec, {"body": {"amount": "1.00"}})

        self.assertEqual(seen[0].header("content-type"), "application/json")
        self.assertEqual(seen[0].body, b'{"amount":"1.00"}')

    def test_maps_statuses_to_errors(self):
        def failing(status):
            return lambda request, options: answer(status, {"message": "no"}, [("x-request-id", "req_1")])

        with self.assertRaises(NotFoundError) as caught:
            call_operation(runtime(failing(404)), GET_ORDER, {"id": "1"})
        self.assertEqual(caught.exception.status, 404)
        self.assertEqual(caught.exception.body, {"message": "no"})
        self.assertEqual(caught.exception.request_id, "req_1")
        self.assertFalse(caught.exception.retryable)
        for status in (429, 503):
            with self.assertRaises(ApiError) as caught:
                call_operation(runtime(failing(status)), GET_ORDER, {"id": "1"})
            self.assertTrue(caught.exception.retryable)
            self.assertNotIsInstance(caught.exception, NotFoundError)

    def test_a_result_with_the_wrong_shape_fails_with_its_path(self):
        with self.assertRaises(DecodeError) as caught:
            call_operation(runtime(lambda request, options: answer(200, {"id": 7})), GET_ORDER, {"id": "1"})
        self.assertEqual(caught.exception.path, "$.id")

    def test_runs_middleware_in_order_around_the_transport(self):
        order = []

        def trace(request, call_next, ctx):
            order.append(ctx.config["label"] + ">")
            response = call_next(request)
            order.append("<" + ctx.config["label"])
            return response

        def transport(request, options):
            order.append("transport")
            return answer(200, {"id": "1"})

        client = runtime(
            transport,
            middleware=(entry("a", trace, {"label": "a"}),),
            registry={"b": entry("b", trace, {"label": "b"})},
            user_middleware=(entry("c", trace, {"label": "c"}),),
        )
        call_operation(client, replace(GET_ORDER, use=("b",)), {"id": "1"})

        self.assertEqual(order, ["a>", "b>", "c>", "transport", "<c", "<b", "<a"])

    def test_middleware_may_call_next_twice_and_sees_the_operation(self):
        calls = []
        operations = []

        def retry(request, call_next, ctx):
            operations.append(ctx.operation.name)
            first = call_next(request)
            return call_next(request) if first.status == 503 else first

        def transport(request, options):
            calls.append(request)
            return answer(503) if len(calls) == 1 else answer(200, {"id": "1"})

        result = call_operation(runtime(transport, middleware=(entry("retry", retry, {}),)), GET_ORDER, {"id": "1"})

        self.assertEqual(len(calls), 2)
        self.assertEqual(result.data["id"], "1")
        self.assertEqual(operations, ["getOrder"])

    def test_a_throwing_listener_never_breaks_the_call(self):
        events = []

        def emitter(request, call_next, ctx):
            ctx.emit("custom.event", {"ok": True})
            return call_next(request)

        def broken(name, fields):
            raise RuntimeError("listener failed")

        client = runtime(lambda request, options: answer(200, {"id": "1"}), middleware=(entry("e", emitter, {}),), listeners=(broken, lambda name, fields: events.append(name)))
        call_operation(client, GET_ORDER, {"id": "1"})

        self.assertEqual(events, ["request.start", "sdkloom.listener_error", "custom.event", "sdkloom.listener_error", "request.end", "sdkloom.listener_error"])

    def test_call_options_override_timeout_headers_and_base_url(self):
        seen = []

        def transport(request, options):
            seen.append((request, options))
            return answer(200, {"id": "1"})

        call_operation(runtime(transport), GET_ORDER, {"id": "1"})
        call_operation(runtime(transport), GET_ORDER, {"id": "1"}, CallOptions(timeout_ms=5, headers={"x-extra": "1"}, base_url="https://other.test"))

        self.assertEqual(seen[0][1].timeout_ms, 30000)
        self.assertEqual(seen[1][1].timeout_ms, 5)
        self.assertEqual(seen[1][0].header("x-extra"), "1")
        self.assertEqual(seen[1][0].url, "https://other.test/orders/1")

    def test_returns_bytes_and_streams_and_passes_stream_bodies_through(self):
        seen = []

        def transport(request, options):
            seen.append(request)
            return HttpResponse(200, (), b"\x09\x08")

        download = OperationSpec(name="download", method="GET", path="/f", result="bytes")
        stream = OperationSpec(name="stream", method="POST", path="/s", body="stream", result="stream")

        self.assertEqual(call_operation(runtime(transport), download, {}).data, b"\x09\x08")
        self.assertEqual(list(call_operation(runtime(transport), stream, {"body": iter([b"\x01", b"\x02"])}).data), [b"\x09\x08"])
        # The stream body reaches the transport as a StreamBody, read once as it is sent: never collected first.
        self.assertIsInstance(seen[1].body, StreamBody)
        self.assertEqual(b"".join(seen[1].body), b"\x01\x02")
        self.assertRaises(StreamConsumedError, lambda: list(seen[1].body))
        self.assertRaises(StreamConsumedError, seen[1].text)
        self.assertEqual(seen[1].header("content-type"), "application/octet-stream")

    def test_a_stream_result_asks_the_transport_for_a_stream_and_never_reads_the_body_whole(self):
        options = []

        def transport(request, send_options):
            options.append(send_options)
            return HttpResponse(200, (), b"", stream=iter([b"one", b"two"]))

        spec = OperationSpec(name="stream", method="GET", path="/s", result="stream")
        data = call_operation(runtime(transport), spec, {}).data

        self.assertTrue(options[0].stream)
        self.assertEqual(list(data), [b"one", b"two"])


class ContextTests(unittest.TestCase):
    def test_state_entries_expire_after_their_time_to_live(self):
        clock = FixedClock(1000)
        state = State(clock)
        state.set("token", "a", ttl_ms=100)
        state.set("forever", "b")

        self.assertEqual(state.get("token"), "a")
        clock.value = 1100
        self.assertIsNone(state.get("token"))
        self.assertEqual(state.get("forever"), "b")
        state.delete("forever")
        self.assertIsNone(state.get("forever"))

    def test_state_is_safe_to_share_between_threads(self):
        state = State(FixedClock())

        def work(index):
            for step in range(200):
                state.set("k%d" % index, step)

        threads = [threading.Thread(target=work, args=(index,)) for index in range(8)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
        self.assertEqual([state.get("k%d" % index) for index in range(8)], [199] * 8)

    def test_the_system_clock_reads_time_and_sleeps(self):
        clock = SystemClock()
        before = clock.now()
        clock.sleep(5)
        self.assertGreaterEqual(clock.now(), before + 4)



class ApiVersionTest(unittest.TestCase):
    def test_an_operation_newer_than_the_pinned_version_is_refused_and_unknown_versions_too(self):
        from sdkloom_runtime.client import ApiVersion, check_api_version
        from sdkloom_runtime.http import ArgumentError

        version = ApiVersion("api-version", "2024-06-20", ("2024-06-20", "2025-01-01"))
        check_api_version(version, "getOrder", "2024-06-20")
        check_api_version(version, "getOrder", None)
        check_api_version(None, "getOrder", "anything")
        with self.assertRaises(ArgumentError) as raised:
            check_api_version(version, "refundOrder", "2025-01-01")
        self.assertEqual(str(raised.exception), "refundOrder needs API version 2025-01-01 or later; this client uses 2024-06-20")
        with self.assertRaises(ArgumentError):
            check_api_version(ApiVersion("api-version", "1999", version.values), "getOrder", None)


def text_answer(status, text=""):
    return HttpResponse(status, (), text.encode("utf-8"))


class MediaTypeTests(unittest.TestCase):
    def setUp(self):
        self.seen = []

    def transport(self, response):
        def send(request, options):
            self.seen.append(request)
            return response

        return send

    def call(self, spec, args=None, response=None):
        return call_operation(runtime(self.transport(response or answer(204))), spec, args or {})

    def test_sends_a_form_body_urlencoded_with_the_wire_names_sorted(self):
        spec = OperationSpec(name="op", method="POST", path="/op", body="form")
        self.call(spec, {"body": {"scope": ["a", "b"], "grant_type": "x y"}})

        self.assertEqual(self.seen[0].header("content-type"), "application/x-www-form-urlencoded")
        self.assertEqual(self.seen[0].body, b"grant_type=x+y&scope=a&scope=b")

    def test_content_type_replaces_the_default_of_a_json_body_and_of_bytes_and_accept_replaces_the_default_accept(self):
        self.call(OperationSpec(name="op", method="POST", path="/op", body="json", content_type="application/merge-patch+json", accept="application/vnd.api+json"), {"body": {"a": 1}})
        self.call(OperationSpec(name="op", method="POST", path="/op", body="bytes", content_type="image/png"), {"body": b"1"})

        self.assertEqual([self.seen[0].header("content-type"), self.seen[0].header("accept"), self.seen[1].header("content-type")], ["application/merge-patch+json", "application/vnd.api+json", "image/png"])

    def test_a_text_result_asks_for_its_media_type_and_is_the_body_even_when_it_looks_like_json(self):
        spec = OperationSpec(name="op", method="GET", path="/op", result="text", accept="text/csv")
        result = self.call(spec, response=text_answer(200, '{"a": 1}'))

        self.assertEqual(result.data, '{"a": 1}')
        self.assertEqual(self.seen[0].header("accept"), "text/csv")
        self.assertEqual(self.call(OperationSpec(name="op", method="GET", path="/op", result="text"), response=text_answer(200)).data, "")

    def test_a_204_or_an_empty_body_is_no_result_when_optional_and_a_decode_error_for_a_required_json_result(self):
        optional = OperationSpec(name="op", method="GET", path="/op", result="json", optional=True)
        required = OperationSpec(name="op", method="GET", path="/op", result="json")

        self.assertIsNone(self.call(optional, response=answer(204)).data)
        self.assertIsNone(self.call(optional, response=text_answer(200)).data)
        self.assertIsNone(self.call(optional, response=text_answer(205, "ignored")).data)
        self.assertEqual(self.call(optional, response=answer(200, {"a": 1})).data, {"a": 1})
        self.assertRaisesRegex(DecodeError, r"got none \(status 204\)", self.call, required, None, answer(204))
        self.assertIsNone(self.call(OperationSpec(name="op", method="GET", path="/op"), response=answer(204)).data)

    def test_typed_response_headers_come_with_the_raw_result(self):
        spec = OperationSpec(name="op", method="HEAD", path="/op", headers=(HeaderSpec("etag", "ETag", "string"), HeaderSpec("left", "X-Left", "int", True)))
        result = self.call(spec, response=HttpResponse(200, (("etag", '"v2"'), ("x-left", "7")), b""))

        self.assertEqual(dict(result.headers), {"etag": '"v2"', "left": 7})
        self.assertEqual(dict(self.call(OperationSpec(name="op", method="GET", path="/op")).headers), {})
        self.assertRaises(DecodeError, self.call, spec)

    def test_a_typed_multipart_body_is_checked_before_the_request_is_sent(self):
        spec = OperationSpec(name="op", method="POST", path="/op", body="multipart", parts=(PartSpec("file", True, False, "text/csv"),))

        self.assertRaises(ArgumentError, self.call, spec, {"body": MultipartForm()})
        self.assertEqual(self.seen, [])
        self.call(spec, {"body": MultipartForm((MultipartPart("file", b"", "a.csv"),))})
        self.assertIn(b"Content-Type: text/csv", self.seen[0].body)


if __name__ == "__main__":
    unittest.main()
