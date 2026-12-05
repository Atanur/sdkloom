# @requirement SDKL-HTTP-001
# @requirement SDKL-HTTP-002
# @requirement SDKL-HTTP-003
from __future__ import absolute_import, division, unicode_literals

import unittest
from decimal import Decimal

import support  # noqa: E402,F401 - puts the kit on the path

from sdkloom_runtime.http import ArgumentError, HttpRequest, HttpResponse, build_url  # noqa: E402


class RequestTests(unittest.TestCase):
    def test_headers_are_case_insensitive_and_replaced(self):
        request = HttpRequest("GET", "https://a.test/x").with_header("Accept", "a").with_header("accept", "b")

        self.assertEqual(request.header("ACCEPT"), "b")
        self.assertEqual(request.headers, (("accept", "b"),))

    def test_requests_are_immutable(self):
        original = HttpRequest("GET", "https://a.test/x")
        changed = original.with_header("x", "1").with_url("https://b.test/").without_header("x").with_body(b"\x01")

        self.assertEqual(original.headers, ())
        self.assertEqual(original.url, "https://a.test/x")
        self.assertIsNone(original.body)
        self.assertEqual(changed.url, "https://b.test/")
        self.assertIsNone(changed.header("x"))
        self.assertEqual(changed.body, b"\x01")


class UrlTests(unittest.TestCase):
    def test_build_url_encodes_path_parameters_and_keeps_query_order(self):
        url = build_url("https://api.test/v1/", "/orders/{id}/items", {"id": "a b/c"}, [("b", "2"), ("a", ["x", "y"]), ("skip", None), ("flag", True)])

        self.assertEqual(url, "https://api.test/v1/orders/a%20b%2Fc/items?b=2&a=x&a=y&flag=true")

    def test_a_path_parameter_of_dots_is_refused(self):
        for value in (".", ".."):
            with self.assertRaisesRegex(ArgumentError, "cannot be"):
                build_url("https://api.test", "/files/{id}", {"id": value}, [])
        self.assertEqual(ArgumentError.name, "ArgumentError")
        self.assertEqual(build_url("https://api.test", "/files/{id}", {"id": "a..b"}, []), "https://api.test/files/a..b")

    def test_encoding_matches_the_typescript_kit(self):
        url = build_url("https://a.test", "/p/{v}", {"v": "!'()*~-_."}, [("q", "a b*~!")])

        self.assertEqual(url, "https://a.test/p/!'()*~-_.?q=a+b*%7E%21")

    def test_numbers_look_the_same_in_every_language(self):
        url = build_url("https://a.test", "/n/{id}", {"id": 7}, [("x", 1.5), ("y", 2.0), ("d", Decimal("1E+3")), ("z", 1e-7), ("w", 1e23)])

        self.assertEqual(url, "https://a.test/n/7?x=1.5&y=2&d=1000&z=1e-7&w=1e%2B23")

    def test_missing_path_parameter(self):
        with self.assertRaisesRegex(ValueError, "missing path parameter id"):
            build_url("https://a.test", "/x/{id}", {}, [])


class ResponseTests(unittest.TestCase):
    def test_reads_text_json_and_headers(self):
        response = HttpResponse(200, (("Content-Type", "application/json"),), b'{"a":1}')

        self.assertEqual(response.text(), '{"a":1}')
        self.assertEqual(response.json(), {"a": 1})
        self.assertEqual(response.json(), {"a": 1})
        self.assertEqual(response.header("content-type"), "application/json")

    def test_an_empty_body_has_no_json_value(self):
        self.assertIsNone(HttpResponse(204, (), b"").json())



class ReservedExpansionTest(unittest.TestCase):
    def test_a_reserved_placeholder_keeps_slashes_and_encodes_each_segment(self):
        self.assertEqual(build_url("https://a.test", "/files/{+path}", {"path": "docs/a b/\u00e7.txt"}, []), "https://a.test/files/docs/a%20b/%C3%A7.txt")
        with self.assertRaises(ArgumentError):
            build_url("https://a.test", "/files/{+path}", {"path": "docs/../secret"}, [])

    def test_a_reserved_route_matches_one_or_more_segments(self):
        from sdkloom_runtime.http import HttpRequest
        from sdkloom_runtime.testing import MockTransport
        from sdkloom_runtime.transport import SendOptions

        transport = MockTransport()
        transport.route("GET", "/files/{+path}/meta").reply(status=200)
        self.assertEqual(transport.send(HttpRequest("GET", "https://a.test/files/a/b/meta"), SendOptions()).status, 200)
        with self.assertRaises(AssertionError):
            transport.send(HttpRequest("GET", "https://a.test/files/meta"), SendOptions())


if __name__ == "__main__":
    unittest.main()
