# -*- coding: utf-8 -*-
# @requirement SDKL-HTTP-005
from __future__ import absolute_import, division, unicode_literals

import re
import unittest

import support  # noqa: E402,F401 - puts the kit on the path

from sdkloom_runtime.multipart import MultipartForm, encode_multipart  # noqa: E402


class MultipartTest(unittest.TestCase):
    def test_encodes_fields_and_files_in_order_with_dispositions_and_the_closing_boundary(self):
        form = MultipartForm().field("title", "Q4 \u00fc").file("report", 'q4 "final".csv', "text/csv", b"a,b\r\n1,2")
        content, content_type = encode_multipart(form, "b0undary")

        self.assertEqual(content_type, "multipart/form-data; boundary=b0undary")
        self.assertEqual(
            content.decode("utf-8"),
            '--b0undary\r\nContent-Disposition: form-data; name="title"\r\n\r\nQ4 \u00fc\r\n'
            + '--b0undary\r\nContent-Disposition: form-data; name="report"; filename="q4 %22final%22.csv"\r\nContent-Type: text/csv\r\n\r\na,b\r\n1,2\r\n'
            + "--b0undary--\r\n",
        )

    def test_a_form_is_immutable_and_the_default_boundary_is_random(self):
        empty = MultipartForm()
        one = empty.field("a", "1")
        first = encode_multipart(one)[1]

        self.assertEqual((len(empty.parts), len(one.parts)), (0, 1))
        self.assertTrue(re.match(r"^multipart/form-data; boundary=sdkloom-[0-9a-f-]{36}$", first), first)
        self.assertNotEqual(first, encode_multipart(one)[1])


if __name__ == "__main__":
    unittest.main()
