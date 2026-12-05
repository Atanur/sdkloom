# @requirement SAMPLE-HTTP-001
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "src"))

from query import build_query  # noqa: E402


class BuildQueryTests(unittest.TestCase):
    def test_keeps_the_given_order(self):
        self.assertEqual(build_query([("b", "2"), ("a", "1")]), "b=2&a=1")

    def test_percent_encodes_values(self):
        self.assertEqual(build_query([("q", "a b&c")]), "q=a+b%26c")


if __name__ == "__main__":
    unittest.main()
