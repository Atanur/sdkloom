# -*- coding: utf-8 -*-
# @requirement SDKL-HTTP-007
from __future__ import absolute_import, division, unicode_literals

import unittest
from decimal import Decimal

import support  # noqa: E402,F401 - puts the kit on the path

from sdkloom_runtime.form import FORM_TYPE, encode_form  # noqa: E402
from sdkloom_runtime.http import ArgumentError  # noqa: E402
from sdkloom_runtime.models import UNSET  # noqa: E402


class Model(object):
    def __init__(self, data):
        self.data = data

    def to_json(self):
        return self.data


class FormTest(unittest.TestCase):
    def test_sorts_fields_by_name_repeats_a_list_and_leaves_out_absent_and_null_fields(self):
        body, content_type = encode_form(Model({"scope": ["read", "write"], "grant_type": "client_credentials", "note": UNSET, "gone": None, "client_id": "app 1"}))

        self.assertEqual(content_type, FORM_TYPE)
        self.assertEqual(body.decode("ascii"), "client_id=app+1&grant_type=client_credentials&scope=read&scope=write")

    def test_percent_encodes_like_a_query_string_and_writes_numbers_and_bools_as_text(self):
        body, _ = encode_form({"a": "a&b=c~d ü", "n": 3600, "big": 9223372036854775807, "on": True, "off": False, "price": Decimal("10.50"), "ratio": 0.5})

        self.assertEqual(body.decode("ascii"), "a=a%26b%3Dc%7Ed+%C3%BC&big=9223372036854775807&n=3600&off=false&on=true&price=10.50&ratio=0.5")

    def test_refuses_what_is_not_an_object_and_nested_values(self):
        self.assertRaises(ArgumentError, encode_form, "x")
        self.assertRaisesRegex(ArgumentError, "must be an object", encode_form, [1])
        self.assertRaisesRegex(ArgumentError, "form field nested must be text", encode_form, {"nested": {"a": 1}})
        self.assertRaises(ArgumentError, encode_form, {"nested": [[1]]})


if __name__ == "__main__":
    unittest.main()
