# -*- coding: utf-8 -*-
# @requirement SDKL-HTTP-001
# @requirement SDKL-HTTP-003
# @requirement SDKL-ERR-001
from __future__ import absolute_import, division, unicode_literals

import unittest

import support  # noqa: E402,F401 - puts the kit on the path

from sdkloom_runtime.client import CallOptions  # noqa: E402
from sdkloom_runtime.compat import REDACTED, Record, redact_headers, redacted_repr  # noqa: E402
from sdkloom_runtime.context import Context  # noqa: E402
from sdkloom_runtime.errors import ApiError  # noqa: E402
from sdkloom_runtime.http import HttpRequest, HttpResponse  # noqa: E402

SENTINEL = "sk_live_SENTINEL_9f2c"


class Credentials(Record):
    _fields = ("user", "token")
    _secret = ("token",)


class RedactedReprTests(unittest.TestCase):
    def test_a_secret_field_shows_redacted_and_the_rest_shows(self):
        text = repr(Credentials("ada", SENTINEL))

        self.assertNotIn(SENTINEL, text)
        self.assertIn(REDACTED, text)
        self.assertIn("'ada'", text)

    def test_redacted_repr_helper_hides_only_the_named_secrets(self):
        text = redacted_repr(Credentials("ada", SENTINEL), ("user", "token"), ("token",))

        self.assertEqual(text, "Credentials(user=%r, token=[REDACTED])" % ("ada",))

    def test_an_unset_secret_is_not_pretended_to_be_present(self):
        self.assertEqual(redacted_repr(Credentials("ada", None), ("user", "token"), ("token",)), "Credentials(user=%r, token=None)" % ("ada",))


class HeaderRedactionTests(unittest.TestCase):
    HEADERS = (
        ("Authorization", "Bearer " + SENTINEL),
        ("COOKIE", "sid=" + SENTINEL),
        ("Set-Cookie", "sid=" + SENTINEL),
        ("Proxy-Authorization", "Basic " + SENTINEL),
        ("X-API-KEY", SENTINEL),
        ("Accept", "application/json"),
    )

    def test_every_sensitive_header_is_redacted_whatever_its_case(self):
        redacted = redact_headers(self.HEADERS)

        self.assertNotIn(SENTINEL, repr(redacted))
        self.assertEqual(redacted[-1], ("Accept", "application/json"))
        self.assertEqual([value for _, value in redacted[:-1]], [REDACTED] * 5)

    def test_a_mapping_of_headers_is_redacted_too(self):
        redacted = redact_headers({"authorization": SENTINEL, "accept": "a"})

        self.assertEqual(redacted, {"authorization": REDACTED, "accept": "a"})

    def test_a_request_never_shows_its_credentials(self):
        text = repr(HttpRequest("GET", "https://a.test/x", self.HEADERS))

        self.assertNotIn(SENTINEL, text)
        self.assertIn(REDACTED, text)
        self.assertIn("application/json", text)

    def test_a_response_never_shows_its_credentials(self):
        text = repr(HttpResponse(401, self.HEADERS, b"nope"))

        self.assertNotIn(SENTINEL, text)
        self.assertIn(REDACTED, text)

    def test_the_headers_of_a_call_never_show_their_credentials(self):
        text = repr(CallOptions(headers={"Authorization": "Bearer " + SENTINEL}))

        self.assertNotIn(SENTINEL, text)
        self.assertIn(REDACTED, text)

    def test_a_middleware_context_hides_its_configuration(self):
        text = repr(Context({"api_key": SENTINEL}, None, None, None, None, None))

        self.assertNotIn(SENTINEL, text)
        self.assertIn(REDACTED, text)

    def test_an_error_and_its_response_never_show_credentials(self):
        response = HttpResponse(401, self.HEADERS, b"nope")
        error = ApiError(401, None, response)

        self.assertNotIn(SENTINEL, str(error))
        self.assertNotIn(SENTINEL, repr(error))
        self.assertNotIn(SENTINEL, repr(error.response))
        self.assertEqual(error.response.header("authorization"), "Bearer " + SENTINEL)


if __name__ == "__main__":
    unittest.main()
