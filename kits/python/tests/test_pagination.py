# @requirement SDKL-PAGE-001
from __future__ import absolute_import, division, unicode_literals

import unittest

import support  # noqa: E402,F401 - puts the kit on the path

from sdkloom_runtime.pagination import paginate  # noqa: E402

PAGES = {"": ([1, 2], "b"), "b": ([3], "c"), "c": ([], None)}


class PaginateTests(unittest.TestCase):
    def test_yields_every_item_page_by_page_until_next_is_none(self):
        fetched = []

        def fetch(cursor):
            fetched.append(cursor)
            return PAGES[cursor]

        items = list(paginate("", fetch, lambda page: page[0], lambda cursor, page, found: page[1]))

        self.assertEqual(items, [1, 2, 3])
        self.assertEqual(fetched, ["", "b", "c"])

    def test_fetches_lazily_and_stops_when_the_caller_stops(self):
        calls = []

        def fetch(offset):
            calls.append(offset)
            return [offset, offset + 1]

        pages = paginate(0, fetch, lambda page: page, lambda offset, page, found: offset + len(found))
        self.assertEqual(calls, [])
        for item in pages:
            if item == 2:
                break
        self.assertEqual(calls, [0, 2])

    def test_an_error_fetching_a_page_ends_the_iteration_with_that_error(self):
        def fetch(page):
            if page == 2:
                raise ValueError("page 2 failed")
            return [page]

        seen = []
        with self.assertRaisesRegex(ValueError, "page 2 failed"):
            for item in paginate(1, fetch, lambda page: page, lambda page, _page, found: page + 1):
                seen.append(item)
        self.assertEqual(seen, [1])


if __name__ == "__main__":
    unittest.main()
