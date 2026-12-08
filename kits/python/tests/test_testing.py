# @requirement SDKL-MOCK-001
# @requirement SDKL-MOCK-002
from __future__ import absolute_import, division, unicode_literals

import unittest

import support  # noqa: E402,F401 - puts the kit on the path

from sdkloom_runtime.http import HttpRequest  # noqa: E402
from sdkloom_runtime.models import DecodeError, as_object, as_string  # noqa: E402
from sdkloom_runtime.testing import FakeClock, MockTransport, OperationMock  # noqa: E402
from sdkloom_runtime.transport import SendOptions  # noqa: E402

BASE = "http://mock.sdkloom.invalid"


def decode_order(value, path):
    obj = as_object(value, path)
    return {"id": as_string(obj.get("id"), path + ".id")}


def get(path):
    return HttpRequest("GET", BASE + path)


class MockTransportTests(unittest.TestCase):
    def test_fails_a_request_no_route_answers(self):
        with self.assertRaisesRegex(AssertionError, r"no mock for GET /x"):
            MockTransport().send(get("/x?y=1"), SendOptions())

    def test_routes_match_path_templates_and_record_calls(self):
        transport = MockTransport()
        route = transport.route("GET", "/orders/{id}").reply(status=200, json={"id": "1"})
        response = transport.send(get("/orders/42"), SendOptions())

        self.assertEqual(response.status, 200)
        self.assertEqual(response.json(), {"id": "1"})
        self.assertEqual(len(route.calls), 1)
        self.assertEqual(transport.calls[0].url, BASE + "/orders/42")
        with self.assertRaisesRegex(AssertionError, r"no mock for GET /orders/42/items"):
            transport.send(get("/orders/42/items"), SendOptions())

    def test_answers_come_in_order_and_the_last_repeats(self):
        transport = MockTransport()
        transport.route("GET", "/x").reply(status=503).reply(status=200)

        self.assertEqual([transport.send(get("/x"), SendOptions()).status for _ in range(3)], [503, 200, 200])

    def test_a_route_with_answers_beats_a_later_one_without(self):
        transport = MockTransport()
        transport.route("GET", "/users/me").reply(status=200)
        by_id = transport.route("GET", "/users/{id}")

        self.assertEqual(transport.send(get("/users/me"), SendOptions()).status, 200)
        with self.assertRaisesRegex(AssertionError, r"mock for GET /users/\{id\} has no answer"):
            transport.send(get("/users/7"), SendOptions())
        by_id.reply(status=204)
        self.assertEqual(transport.send(get("/users/me"), SendOptions()).status, 204)

    def test_a_route_without_answers_fails_clearly(self):
        transport = MockTransport()
        transport.route("GET", "/orders/{id}")

        with self.assertRaisesRegex(AssertionError, r"mock for GET /orders/\{id\} has no answer"):
            transport.send(get("/orders/1"), SendOptions())


class OperationMockTests(unittest.TestCase):
    def test_text_is_answered_as_json_and_bytearray_as_raw_bytes(self):
        transport = MockTransport()
        mock = OperationMock("getName", transport.route("GET", "/name"))

        mock.returns(str("abc"))
        self.assertEqual(transport.send(HttpRequest("GET", "https://a.test/name"), SendOptions()).body, b'"abc"')
        mock.returns(bytearray(b"raw"))
        self.assertEqual(transport.send(HttpRequest("GET", "https://a.test/name"), SendOptions()).body, b"raw")

    def test_validates_values_fails_raises_and_records_calls(self):
        transport = MockTransport()
        mock = OperationMock("getOrder", transport.route("GET", "/orders/{id}"), decode_order)

        with self.assertRaises(DecodeError) as caught:
            mock.returns({"id": 1})
        self.assertEqual(caught.exception.path, "$.id")
        self.assertIs(mock.then, mock)
        mock.returns({"id": "a"}).then.fails(404, {"message": "no"}).then.raises(RuntimeError("boom"))

        self.assertEqual(transport.send(get("/orders/1"), SendOptions()).json(), {"id": "a"})
        failed = transport.send(get("/orders/1"), SendOptions())
        self.assertEqual((failed.status, failed.json()), (404, {"message": "no"}))
        with self.assertRaisesRegex(RuntimeError, "boom"):
            transport.send(get("/orders/1"), SendOptions())
        self.assertEqual(len(mock.calls), 3)

    def test_when_answers_only_matching_requests(self):
        transport = MockTransport()
        mock = OperationMock("getOrder", transport.route("GET", "/orders/{id}"), decode_order)
        mock.returns({"id": "normal"})
        mock.when(lambda request: request.url.endswith("/special")).returns({"id": "special"})

        self.assertEqual(transport.send(get("/orders/special"), SendOptions()).json(), {"id": "special"})
        self.assertEqual(transport.send(get("/orders/1"), SendOptions()).json(), {"id": "normal"})

    def test_an_encoder_turns_values_into_their_wire_form_before_they_are_checked_and_sent(self):
        transport = MockTransport()
        mock = OperationMock("getOrder", transport.route("GET", "/orders/{id}"), decode_order, lambda value: {"id": value["id"].upper()})
        mock.returns({"id": "a"})
        mock.when(lambda request: request.url.endswith("/special")).returns({"id": "b"})

        self.assertEqual(transport.send(get("/orders/1"), SendOptions()).json(), {"id": "A"})
        self.assertEqual(transport.send(get("/orders/special"), SendOptions()).json(), {"id": "B"})

    def test_bytes_are_returned_as_the_body(self):
        transport = MockTransport()
        OperationMock("download", transport.route("GET", "/f")).returns(bytearray(b"\x01\x02"))  # bytearray: bytes on 2.7 too

        self.assertEqual(transport.send(get("/f"), SendOptions()).body, b"\x01\x02")


class FakeClockTests(unittest.TestCase):
    def test_moves_only_when_slept_or_advanced(self):
        clock = FakeClock()
        self.assertEqual(clock.now(), 0)
        clock.sleep(100)
        clock.advance(50)
        self.assertEqual(clock.now(), 150)


class TextMockTests(unittest.TestCase):
    def test_a_text_mock_answers_the_text_as_text_plain_and_none_as_no_content(self):
        transport = MockTransport()
        OperationMock("export", transport.route("GET", "/export"), text=True).returns("id,name\r\n")
        OperationMock("latest", transport.route("GET", "/latest"), decode_order).returns(None)
        text = transport.send(get("/export"), SendOptions())
        none = transport.send(get("/latest"), SendOptions())

        self.assertEqual(text.text(), "id,name\r\n")
        self.assertEqual(text.header("content-type"), "text/plain; charset=utf-8")
        self.assertEqual(none.body, b"")
        self.assertTrue(OperationMock("export", transport.route("GET", "/export"), text=True).when(lambda request: True)._text)


if __name__ == "__main__":
    unittest.main()
