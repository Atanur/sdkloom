# sdkloom Python kit: iterating over every item of a paginated operation.

from __future__ import absolute_import, division, unicode_literals

try:  # type names for annotations; Python 2.7 has no typing module
    from typing import Any, Callable, Iterator, Optional, Sequence  # noqa: F401
except ImportError:  # pragma: no cover - Python 2.7
    pass

# @block       pagination.iterate
# @summary     Walks the pages of a paginated operation lazily: fetches a page, yields its items, asks for the next call's parameters (None ends), so callers write one for loop.
# @versions    >=2.7
# @source      [1] https://docs.python.org/3/glossary.html#term-generator-function
# @quote       [1] "A function which returns a generator object. It looks like a normal function except that it contains yield expressions"
# @retrieved   2026-12-05
# @tests       tests/test_pagination.py
# @requirement SDKL-PAGE-001


def paginate(first, fetch, items, next_params):
    # type: (Any, Callable[[Any], Any], Callable[[Any], Sequence[Any]], Callable[[Any, Any, Sequence[Any]], Optional[Any]]) -> Iterator[Any]
    """Every item of every page, fetched one page at a time as the caller iterates."""
    params = first
    while params is not None:
        page = fetch(params)
        found = items(page)
        for item in found:
            yield item
        params = next_params(params, page, found)
# @end
