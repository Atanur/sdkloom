# Sample kit used to dogfood `sdkloom kit check`.
# The source and quote below are synthetic (example.org) and only show the format.
# Real kits cite primary sources and verbatim quotes.

# @block       http.build_query
# @summary     Encodes query parameters in the order they are given.
# @versions    >=3.8
# @strategy    urllib-parse
# @source      [1] https://docs.example.org/urllib-parse
# @quote       [1] "Synthetic quote used only by the sample kit."
# @retrieved   2026-12-05
# @tests       tests/test_query.py::BuildQueryTests
# @requirement SAMPLE-HTTP-001
from urllib.parse import urlencode


def build_query(params):
    """Returns `params` (a sequence of name/value pairs) as a query string."""
    return urlencode(list(params))
# @end
