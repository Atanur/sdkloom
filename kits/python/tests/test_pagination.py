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



class NextLinkTest(unittest.TestCase):
    def test_reads_rel_next_quoted_or_not_among_several_types_in_any_case(self):
        from sdkloom_runtime.client import resolve_url
        from sdkloom_runtime.pagination import next_link

        self.assertEqual(next_link('<https://a.test/x?page=2&s=a,b>; rel="next", <https://a.test/x?page=9>; rel="last"'), "https://a.test/x?page=2&s=a,b")
        self.assertEqual(next_link('<https://a.test/x?page=1>; rel="prev first", <https://a.test/x?page=3>; REL="Next last"'), "https://a.test/x?page=3")
        self.assertEqual(next_link("</x?page=4>; title=more; rel=next"), "/x?page=4")
        self.assertIsNone(next_link('<https://a.test/x?page=1>; rel="prev"'))
        self.assertIsNone(next_link(None))
        self.assertEqual(resolve_url("https://a.test/v1/", "/v1/x?page=2"), "https://a.test/v1/x?page=2")
        self.assertEqual(resolve_url("https://a.test/v1", "x?page=2"), "https://a.test/v1/x?page=2")
        self.assertEqual(resolve_url("https://a.test/v1", "https://b.test/y"), "https://b.test/y")
        self.assertEqual(resolve_url("https://a.test/v1", "//b.test/y"), "https://b.test/y")

    def test_resolve_page_url_refuses_another_origin_or_a_scheme_change_unless_allowed(self):
        from sdkloom_runtime.http import ArgumentError
        from sdkloom_runtime.pagination import resolve_page_url

        self.assertEqual(resolve_page_url("https://a.test/v1", "/v2?page=2"), "https://a.test/v2?page=2")
        self.assertEqual(resolve_page_url("https://a.test/v1", "https://a.test/v2?page=2"), "https://a.test/v2?page=2")
        self.assertEqual(resolve_page_url("https://a.test:443/v1", "https://a.test:443/v2"), "https://a.test:443/v2")
        self.assertEqual(resolve_page_url("https://a.test", "https://b.test/y", ["https://b.test"]), "https://b.test/y")
        with self.assertRaisesRegex(ArgumentError, r"is on https://b\.test;"):
            resolve_page_url("https://a.test", "https://b.test/y")
        with self.assertRaisesRegex(ArgumentError, r"is on http://a\.test;"):
            resolve_page_url("https://a.test", "http://a.test/y")
        with self.assertRaisesRegex(ArgumentError, r"not an absolute http\(s\) URL"):
            resolve_page_url("https://a.test", "mailto:someone@example.com")


if __name__ == "__main__":
    unittest.main()
