# -*- coding: utf-8 -*-
# @requirement SDKL-JSON-001
# @requirement SDKL-JSON-002
# @requirement SDKL-JSON-003
# @requirement SDKL-JSON-004
# @requirement SDKL-JSON-006
from __future__ import absolute_import, division, unicode_literals

import unittest
from collections import OrderedDict
from decimal import Decimal

import support  # noqa: E402,F401 - puts the kit on the path

from sdkloom_runtime.models import (  # noqa: E402
    UNSET,
    DecodeError,
    as_boolean,
    as_bytes,
    as_date,
    as_datetime,
    as_unknown,
    as_unknown_field,
    as_uuid,
    encode_bytes,
    as_decimal,
    as_enum,
    as_integer,
    as_list,
    as_map,
    as_number,
    as_object,
    as_string,
    encode_json,
    json_kind,
    one_of_mismatch,
    with_tag,
    field,
)


class DecodeTests(unittest.TestCase):
    def test_objects_keep_fields_they_do_not_know(self):
        self.assertEqual(as_object({"a": 1, "extra": "x"}, "$"), {"a": 1, "extra": "x"})

    def test_enums_keep_values_they_do_not_know(self):
        self.assertEqual(as_enum("EUR", "$.currency", ["TRY", "USD"]), "EUR")
        with self.assertRaisesRegex(DecodeError, r"\$\.currency: expected one of TRY, USD, got number 1"):
            as_enum(1, "$.currency", ["TRY", "USD"])

    def test_errors_name_the_path_the_expected_type_and_the_value(self):
        cases = [
            (as_string, 1, r"\$: expected a string, got number 1"),
            (as_integer, 1.5, r"\$: expected an integer, got number 1\.5"),
            (as_integer, True, r"\$: expected an integer, got boolean true"),
            (as_number, "1", r'\$: expected a number, got string "1"'),
            (as_boolean, None, r"\$: expected a boolean, got null"),
            (as_object, [], r"\$: expected an object, got array"),
        ]
        for decode, value, message in cases:
            with self.assertRaisesRegex(DecodeError, message):
                decode(value, "$")
        self.assertEqual(as_integer(2.0, "$"), 2)

    def test_integers_keep_every_digit_up_to_64_bits(self):
        self.assertEqual(as_integer(9007199254740993, "$"), 9007199254740993)
        self.assertEqual(as_integer(9223372036854775807, "$"), 9223372036854775807)
        self.assertEqual(as_integer(-9223372036854775808, "$"), -9223372036854775808)
        for beyond in (9223372036854775808, -9223372036854775809, 1e30):
            with self.assertRaisesRegex(DecodeError, r"\$: expected an integer"):
                as_integer(beyond, "$")
        self.assertEqual(as_number(1.5, "$"), 1.5)
        self.assertIs(as_boolean(False, "$"), False)

    def test_decimals_accept_strings_and_numbers(self):
        self.assertEqual(as_decimal("10.50", "$"), Decimal("10.50"))
        self.assertEqual(as_decimal(10.5, "$"), Decimal("10.5"))
        with self.assertRaisesRegex(DecodeError, r'\$\.amount: expected a decimal, got string "1e3x"'):
            as_decimal("1e3x", "$.amount")

    def test_lists_and_maps_decode_every_item_with_its_path(self):
        self.assertEqual(as_list([1, 2], "$.l", as_integer), [1, 2])
        with self.assertRaisesRegex(DecodeError, r"\$\.l\[1\]: expected an integer"):
            as_list([1, "x"], "$.l", as_integer)
        self.assertEqual(as_map({"a": 1}, "$.m", as_integer), {"a": 1})
        with self.assertRaisesRegex(DecodeError, r"\$\.m\.a: expected an integer"):
            as_map({"a": "x"}, "$.m", as_integer)

    def test_optional_and_nullable_are_independent(self):
        obj = as_object({"a": None}, "$")

        self.assertIsNone(field(obj, "a", "$", as_string, optional=False, nullable=True))
        # Many servers send null for a field they leave out: for an optional field that cannot be null it is UNSET.
        self.assertIs(field(obj, "a", "$", as_string, optional=True, nullable=False), UNSET)
        with self.assertRaisesRegex(DecodeError, r"\$\.a: expected a string, got null"):
            field(obj, "a", "$", as_string, optional=False, nullable=False)
        self.assertIs(field(obj, "b", "$", as_string, optional=True, nullable=False), UNSET)
        with self.assertRaisesRegex(DecodeError, r"\$\.b: is required"):
            field(obj, "b", "$", as_string, optional=False, nullable=True)

    def test_unset_is_a_falsy_singleton(self):
        self.assertFalse(UNSET)
        self.assertEqual(repr(UNSET), "UNSET")
        self.assertIs(type(UNSET)(), UNSET)


class EncodeTests(unittest.TestCase):
    def test_a_union_variant_gets_its_tag_after_its_fields(self):
        tagged = with_tag(OrderedDict([("brand", "visa"), ("type", "old")]), "type", "card")

        self.assertEqual(list(tagged.items()), [("brand", "visa"), ("type", "card")])

    def test_drops_unset_fields_and_writes_utf8(self):
        # An OrderedDict, so the expected text is the same on Python 2.7, whose dicts have no order.
        encoded = encode_json(OrderedDict([("a", 1), ("b", UNSET), ("c", "ş"), ("d", Decimal("1.50")), ("e", None)]))

        self.assertEqual(encoded, '{"a":1,"c":"ş","d":"1.50","e":null}'.encode("utf-8"))

    def test_uses_to_json_of_models(self):
        class Model:
            def to_json(self):
                return {"x": Decimal("2"), "y": UNSET}

        self.assertEqual(encode_json([Model()]), b'[{"x":"2"}]')


class OneOfTests(unittest.TestCase):
    def test_json_kind_names_what_json_calls_a_value(self):
        class Model(object):
            def to_json(self):
                return {}

        kinds = [json_kind(value) for value in (None, True, "a", 1, 1.5, [1], (1,), {}, Model(), Decimal(1))]
        self.assertEqual(kinds, ["null", "boolean", "string", "number", "number", "array", "array", "object", "object", "other"])

    def test_one_of_mismatch_lists_the_kinds_a_one_of_accepts(self):
        error = one_of_mismatch("$.to", ["string", "array"], 5)
        self.assertEqual(str(error), "$.to: expected a value of one of these JSON kinds: string, array, got number 5")


    def test_date_time_and_date_follow_rfc_3339_and_keep_the_string(self):
        for good in ("2026-01-01T00:00:00Z", "2026-01-01t00:00:00.123z", "2024-02-29T23:59:60+23:59", "2026-12-31T12:00:00-05:30"):
            self.assertEqual(as_datetime(good, "$"), good)
        for bad in ("2026-01-01", "2026-13-01T00:00:00Z", "2026-02-29T00:00:00Z", "1900-02-29T00:00:00Z", "2026-04-31T00:00:00Z",
                    "2026-01-01T24:00:00Z", "2026-01-01T00:60:00Z", "2026-01-01T00:00:61Z", "2026-01-01T00:00:00+24:00",
                    "2026-01-01T00:00:00+00:60", "2026-01-01T00:00:00", "2026-01-01 00:00:00Z", "2026-01-01T00:00:00Z\n", 5):
            with self.assertRaisesRegex(DecodeError, "expected an RFC 3339 date-time"):
                as_datetime(bad, "$.at")
        self.assertEqual(as_date("2000-02-29", "$"), "2000-02-29")
        for bad in ("2026-02-29", "2026-00-10", "2026-01-00", "2026-1-01", "2026-01-01\n", None):
            with self.assertRaisesRegex(DecodeError, "expected an RFC 3339 full-date"):
                as_date(bad, "$")

    def test_uuid_is_hex_and_dash_in_either_case(self):
        for good in ("00000000-0000-4000-8000-000000000000", "ABCDEF01-2345-6789-abcd-EF0123456789"):
            self.assertEqual(as_uuid(good, "$"), good)
        for bad in ("00000000000040008000000000000000", "0000000-0000-4000-8000-000000000000", "g0000000-0000-4000-8000-000000000000", "00000000-0000-4000-8000-000000000000\n", 1):
            with self.assertRaisesRegex(DecodeError, "expected a UUID"):
                as_uuid(bad, "$")

    def test_bytes_are_standard_base64_with_optional_padding(self):
        self.assertEqual(encode_bytes(b"\xfb\xff"), "+/8=")
        self.assertEqual(encode_bytes(b""), "")
        self.assertEqual(as_bytes("+/8=", "$"), b"\xfb\xff")
        self.assertEqual(as_bytes("+/8", "$"), b"\xfb\xff")
        self.assertEqual(as_bytes("QQ", "$"), b"A")
        self.assertEqual(as_bytes("", "$"), b"")
        for bad in ("-_8=", "QQ=", "Q", "QUJDR", "Q===", "QQ==QQ==", "QQ ==", "QQ==\n", " QQ", 3):
            with self.assertRaisesRegex(DecodeError, "expected base64 bytes"):
                as_bytes(bad, "$.blob")

    def test_unknown_keeps_any_value_and_a_field_refuses_null(self):
        value = {"a": [1, None, {"b": 2.5}]}
        self.assertIs(as_unknown(value, "$"), value)
        self.assertIsNone(as_unknown(None, "$"))
        self.assertIs(as_unknown_field(value, "$"), value)
        with self.assertRaisesRegex(DecodeError, "expected a JSON value, got null"):
            as_unknown_field(None, "$.data")


if __name__ == "__main__":
    unittest.main()
