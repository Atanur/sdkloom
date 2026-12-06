# @requirement TEMPLATE-EXAMPLE-001
# A kit's tests run on every version in versions.json "test". `@tests` in a block points to a file here (and may name a
# class or test after "::"; kit check only verifies that the file exists).
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "src"))

from example import join_path  # noqa: E402


class JoinPathTests(unittest.TestCase):
    def test_joins_with_one_slash(self):
        self.assertEqual(join_path("a/", "/b", "c"), "a/b/c")

    def test_skips_empty_segments(self):
        self.assertEqual(join_path("a", "", "b"), "a/b")


if __name__ == "__main__":
    unittest.main()
