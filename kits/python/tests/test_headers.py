# @requirement SDKL-HTTP-012
from __future__ import absolute_import, division, unicode_literals

import unittest
from decimal import Decimal

import support  # noqa: E402,F401 - puts the kit on the path

from sdkloom_runtime.headers import HeaderSpec, read_headers  # noqa: E402
from sdkloom_runtime.http import HttpResponse  # noqa: E402
from sdkloom_runtime.models import DecodeError  # noqa: E402

SPECS = (
    HeaderSpec("etag", "ETag", "string"),
    HeaderSpec("remaining", "X-RateLimit-Remaining", "int", True),
    HeaderSpec("limit", "X-RateLimit-Limit", "int64", True),
    HeaderSpec("ratio", "X-Ratio", "number", True),
    HeaderSpec("cached", "X-Cached", "bool", True),
    HeaderSpec("price", "X-Price", "decimal", True),
    HeaderSpec("mode", "X-Mode", "enum", True, ("a", "b")),
)


def response(*headers):
    return HttpResponse(200, tuple(headers), b"")


class HeadersTest(unittest.TestCase):
    def test_reads_headers_case_insensitively_and_converts_them_to_their_types(self):
        headers = read_headers(
            response(("etag", '"v1"'), ("x-ratelimit-remaining", "41"), ("X-RATELIMIT-LIMIT", "9223372036854775807"), ("x-ratio", "0.5"), ("x-cached", "true"), ("x-price", "10.50"), ("x-mode", "c")),
            SPECS,
        )

        self.assertEqual(
            dict(headers),
            {"etag": '"v1"', "remaining": 41, "limit": 9223372036854775807, "ratio": 0.5, "cached": True, "price": Decimal("10.50"), "mode": "c"},
        )

    def test_leaves_out_an_optional_header_the_response_does_not_carry(self):
        self.assertEqual(dict(read_headers(response(("etag", "x")), SPECS)), {"etag": "x"})

    def test_a_missing_required_header_or_one_that_does_not_convert_is_a_decode_error(self):
        self.assertRaisesRegex(DecodeError, "header ETag: the response has no such header", read_headers, response(), SPECS)
        for name, value in (("x-ratelimit-remaining", "many"), ("x-ratelimit-limit", "1.5"), ("x-ratio", "fast"), ("x-cached", "yes"), ("x-price", "ten")):
            self.assertRaises(DecodeError, read_headers, response(("etag", "x"), (name, value)), SPECS)


if __name__ == "__main__":
    unittest.main()
