# -*- coding: utf-8 -*-
# @requirement SDKL-XPILE-001
# @requirement SDKL-HELP-001
from __future__ import absolute_import, division, unicode_literals

import math
import unittest

import support  # noqa: E402,F401 - puts the kit on the path

from sdkloom_runtime.lang import (  # noqa: E402
    js_btoa, js_div, js_get, js_hmac_sha256_base64, js_hmac_sha256_hex, js_index_of, js_len, js_mod, js_number, js_pow, js_random_uuid, js_same, js_slice,
    js_sort_numbers, js_sort_strings, js_str, js_trim,
)

INF = float("inf")  # math.inf needs Python 3.5


class StringTests(unittest.TestCase):
    def test_converts_values_like_javascript_string(self):
        cases = [(None, "null"), (True, "true"), (False, "false"), (2, "2"), (2.0, "2"), (-0.0, "0"), (0.5, "0.5"), (1e21, "1e+21"), (1e-7, "1e-7"), (1e-5, "0.00001"), (-2.5e-6, "-0.0000025"),
                 (123456789012.5, "123456789012.5"), (0.1 + 0.2, "0.30000000000000004"), (8.700326121778885e16, "87003261217788850"), (1e23, "1e+23"), (float("nan"), "NaN"), (float("inf"), "Infinity"),
                 (float("-inf"), "-Infinity"), ("ş", "ş"), ([1, "a", None], "1,a,"), ({"a": 1}, "[object Object]")]
        for value, expected in cases:
            self.assertEqual(js_str(value), expected, value)


class NumberTests(unittest.TestCase):
    def test_parses_text_like_javascript_number(self):
        self.assertEqual(js_number(" 12 "), 12)
        self.assertEqual(js_number(""), 0)
        self.assertEqual(js_number("1e3"), 1000)
        self.assertEqual(js_number("0x10"), 16)
        self.assertEqual(js_number("-1.5"), -1.5)
        self.assertEqual(js_number("Infinity"), INF)
        self.assertTrue(math.isnan(js_number("12px")))
        self.assertTrue(math.isnan(js_number("inf")))


class RemainderTests(unittest.TestCase):
    def test_the_sign_follows_the_dividend(self):
        self.assertEqual(js_mod(-7, 3), -1)
        self.assertEqual(js_mod(7, -3), 1)
        self.assertEqual(js_mod(7.5, 2), 1.5)
        self.assertIsInstance(js_mod(7, 3), int)
        self.assertTrue(math.isnan(js_mod(1, 0)))


class OperatorTests(unittest.TestCase):
    def test_strict_equality_keeps_booleans_apart_from_numbers(self):
        self.assertFalse(js_same(True, 1))
        self.assertFalse(js_same(0, False))
        self.assertTrue(js_same(2, 2.0))
        self.assertTrue(js_same(None, None))
        self.assertTrue(js_same("a", "a"))

    def test_division_and_powers_follow_ieee_instead_of_raising(self):
        self.assertEqual(js_div(1, 0), INF)
        self.assertEqual(js_div(-1, 0), -INF)
        self.assertEqual(js_div(1, -0.0), -INF)
        self.assertTrue(math.isnan(js_div(0, 0)))
        self.assertEqual(js_div(7, 2), 3.5)
        self.assertEqual(js_pow(0, -1), INF)
        self.assertEqual(js_pow(2, -1), 0.5)
        self.assertTrue(math.isnan(js_pow(-8, 1 / 3)))


class Base64Tests(unittest.TestCase):
    def test_encodes_single_byte_text_like_btoa_and_rejects_the_rest(self):
        self.assertEqual(js_btoa("user:pass"), "dXNlcjpwYXNz")
        self.assertEqual(js_btoa("\u00ff"), "/w==")
        with self.assertRaisesRegex(ValueError, "InvalidCharacterError"):
            js_btoa("\u015f")


class FieldTests(unittest.TestCase):
    def test_reads_object_fields_and_fails_on_null_like_javascript(self):
        self.assertEqual(js_get({"token": "t"}, "token"), "t")
        self.assertIsNone(js_get({"token": "t"}, "other"))
        self.assertIsNone(js_get([1], "token"))
        with self.assertRaisesRegex(TypeError, "Cannot read properties of null \\(reading 'token'\\)"):
            js_get(None, "token")



class HelpersTest(unittest.TestCase):
    def test_random_uuid_makes_distinct_version_4_uuids(self):
        import re

        ids = set(js_random_uuid() for _ in range(100))
        self.assertEqual(len(ids), 100)
        for value in ids:
            self.assertTrue(re.match(r"^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$", value), value)

    def test_hmac_helpers_match_rfc_4231_test_case_2(self):
        self.assertEqual(js_hmac_sha256_hex("Jefe", "what do ya want for nothing?"), "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843")
        self.assertEqual(js_hmac_sha256_base64("Jefe", "what do ya want for nothing?"), "W9zBRr9gdU5qBCQmCJV1x1oAPwidJzmDnexYuWTsOEM=")

    def test_a_request_text_is_its_utf8_body(self):
        from sdkloom_runtime.http import HttpRequest

        self.assertEqual(HttpRequest("POST", "https://a.example", (), '{"\u00e9":1}'.encode("utf-8")).text(), '{"\u00e9":1}')
        self.assertEqual(HttpRequest("GET", "https://a.example").text(), "")


if __name__ == "__main__":
    unittest.main()


class StringMethodTests(unittest.TestCase):
    smile = "\U0001F600"

    def test_positions_count_utf16_code_units_like_javascript(self):
        text = "a" + self.smile + "bc"
        self.assertEqual(js_len(text), 5)
        self.assertEqual(js_index_of(text, "c"), 4)
        self.assertEqual(js_index_of(text, "nope"), -1)
        self.assertEqual(js_index_of(text, ""), 0)
        self.assertEqual(js_slice(text, 3), "bc")
        self.assertEqual(js_slice(text, 0, 1), "a")

    def test_slice_clamps_and_counts_from_the_end_like_javascript(self):
        self.assertEqual(js_slice("hello", -3, -1), "ll")
        self.assertEqual(js_slice("hello", 2, 1), "")
        self.assertEqual(js_slice("hello", -100, 100), "hello")
        self.assertEqual(js_slice("hello", 1), "ello")

    def test_trim_strips_exactly_the_javascript_white_space(self):
        self.assertEqual(js_trim("\u00a0\ufeff\u2028 x y \u3000\t\n"), "x y")
        # U+180E and U+200B are not white space in JavaScript.
        self.assertEqual(js_len(js_trim("\u180e\u200bx\u200b\u180e")), 5)

    def test_sorts_strings_by_utf16_code_units_and_numbers_by_value(self):
        self.assertEqual(js_sort_strings(["b", "\uff61", self.smile, "a", "B"]), ["B", "a", "b", self.smile, "\uff61"])
        original = ["b", "a"]
        js_sort_strings(original)
        self.assertEqual(original, ["b", "a"])
        self.assertEqual(js_sort_numbers([10, 9, 1.5, -2], False), [-2, 1.5, 9, 10])
        self.assertEqual(js_sort_numbers([10, 9, 1.5, -2], True), [10, 9, 1.5, -2])
        self.assertRaises(TypeError, js_sort_numbers, [1, "2"], False)
        self.assertRaises(TypeError, js_sort_strings, ["a", 1])
