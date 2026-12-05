# -*- coding: utf-8 -*-
# @requirement SDKL-HTTP-004
from __future__ import absolute_import, division, unicode_literals

import unittest

import support  # noqa: E402,F401 - puts the kit on the path

from sdkloom_runtime.compat import Record, factory, is_integer, is_text, json_loads, message_of, number_text, quote, replace, to_text  # noqa: E402
from sdkloom_runtime.http import build_url  # noqa: E402
from sdkloom_runtime.models import encode_json  # noqa: E402


class Point(Record):
    _fields = ("x", "y", "tags")
    _defaults = {"y": 0, "tags": factory(list)}


class Tagged(Record):
    _fields = ("name", "extra")
    _defaults = {"extra": factory(dict)}
    _hidden = ("extra",)


class RecordTests(unittest.TestCase):
    def test_hidden_fields_are_kept_but_not_compared_or_shown(self):
        tagged = Tagged("a", {"x": 1})

        self.assertEqual(tagged.extra, {"x": 1})
        self.assertEqual(tagged, Tagged("a"))
        self.assertTrue(repr(tagged).startswith("Tagged(name=") and "extra" not in repr(tagged))

    def test_fields_defaults_equality_and_repr(self):
        point = Point(1, tags=["a"])

        self.assertEqual((point.x, point.y, point.tags), (1, 0, ["a"]))
        self.assertEqual(point, Point(x=1, y=0, tags=["a"]))
        self.assertNotEqual(point, Point(2))
        self.assertFalse(point != Point(1, 0, ["a"]))
        self.assertEqual(repr(Point(1, 2, [])), "Point(x=1, y=2, tags=[])")

    def test_factories_give_every_instance_its_own_value(self):
        self.assertIsNot(Point(1).tags, Point(1).tags)

    def test_records_are_immutable_and_changed_with_replace(self):
        point = Point(1)

        with self.assertRaises(AttributeError):
            point.x = 2
        moved = replace(point, x=2)

        self.assertEqual((point.x, moved.x, moved.y), (1, 2, 0))
        self.assertEqual(hash(Point(1, 2, ())), hash(Point(1, 2, ())))

    def test_wrong_arguments_are_refused(self):
        with self.assertRaisesRegex(TypeError, "missing x"):
            Point()
        with self.assertRaisesRegex(TypeError, "unexpected argument z"):
            Point(1, z=2)
        with self.assertRaisesRegex(TypeError, "two values for x"):
            Point(1, x=2)
        with self.assertRaisesRegex(TypeError, "at most 3 arguments"):
            Point(1, 2, 3, 4)


class TextTests(unittest.TestCase):
    def test_native_strings_with_utf8_work_like_text(self):
        # On Python 2.7 "café".encode("utf-8") is what a file without unicode_literals holds; on 3 these are bytes and stay so.
        native = "café".encode("utf-8") if str is bytes else "café"

        self.assertEqual(to_text(native), "café")
        self.assertEqual(encode_json({"name": native}), '{"name":"café"}'.encode("utf-8"))
        self.assertEqual(build_url("https://a.test", "/p/{id}", {"id": native}, [("q", native)]), "https://a.test/p/caf%C3%A9?q=caf%C3%A9")
        self.assertEqual(message_of(ValueError(native)), "café")

    def test_text_numbers_and_json_behave_the_same_on_every_version(self):
        self.assertTrue(is_text("a") and not is_text(1))
        self.assertTrue(is_integer(10 ** 20) and not is_integer(True))
        self.assertEqual(number_text(0.1 + 0.2), "0.30000000000000004")
        self.assertEqual(list(json_loads('{"b":1,"a":2}').keys()), ["b", "a"])
        for constant in ["NaN", "Infinity", "-Infinity"]:
            self.assertRaises(ValueError, json_loads, constant)
        self.assertEqual(quote("ş ~", safe=""), "%C5%9F%20~")


if __name__ == "__main__":
    unittest.main()
