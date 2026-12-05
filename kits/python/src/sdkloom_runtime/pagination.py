# sdkloom Python kit: iterating over every item of a paginated operation.

from __future__ import absolute_import, division, unicode_literals

import re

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


# @block       pagination.link
# @summary     Finds the next page's URL in a Link header (RFC 8288): splits link-values at commas outside <...>, reads the rel parameter (quoted or not, several relation types allowed, compared case-insensitively) and returns the target of rel="next".
# @versions    >=2.7
# @source      [1] https://www.rfc-editor.org/rfc/rfc8288#section-3
# @quote       [1] "The Link header field provides a means for serialising one or more links into HTTP headers."
# @quote       [1] "The rel parameter can, however, contain multiple link relation types."
# @quote       [1] "MUST be compared character by character in a case-insensitive fashion."
# @retrieved   2026-12-06
# @tests       tests/test_pagination.py
# @requirement SDKL-PAGE-001

_LINK_VALUE = re.compile(r"<([^>]*)>([^,]*)")


def next_link(header):
    # type: (Optional[str]) -> Optional[str]
    """The URL of the link with relation type "next" in a Link header, or None."""
    for target, params in _LINK_VALUE.findall(header or ""):
        for param in params.split(";"):
            name, _, value = param.partition("=")
            if name.strip().lower() != "rel" or not value:
                continue
            if "next" in value.strip().strip('"').lower().split():
                return target
            break
    return None
# @end
