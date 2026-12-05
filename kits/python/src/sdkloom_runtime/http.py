# sdkloom Python kit: HTTP request and response values, URL building.
from __future__ import absolute_import, division, unicode_literals

import re
from decimal import Decimal

from .compat import Record, json_loads, number_text, quote, quote_plus, replace, text_type

try:  # type names for annotations in generated code and type checkers; Python 2.7 has no typing module
    from typing import Any, Mapping, Optional, Sequence, Tuple, Union  # noqa: F401
except ImportError:  # pragma: no cover
    pass

# @block       http.request
# @summary     An immutable HTTP request whose header names are matched case-insensitively.
# @versions    >=2.7
# @source      [1] https://www.rfc-editor.org/rfc/rfc9110#section-5.1
# @quote       [1] "Field names are case-insensitive"
# @retrieved   2026-12-05
# @tests       tests/test_http.py
# @requirement SDKL-HTTP-001
def find_header(headers, name):
    # type: (Tuple[Tuple[str, str], ...], str) -> Optional[str]
    key = name.lower()
    for candidate, value in headers:
        if candidate.lower() == key:
            return value
    return None


def _without_header(headers, name):
    # type: (Tuple[Tuple[str, str], ...], str) -> Tuple[Tuple[str, str], ...]
    key = name.lower()
    return tuple(item for item in headers if item[0].lower() != key)


class HttpRequest(Record):
    """method, url, headers (a tuple of (name, value) pairs) and body (bytes or None)."""

    _fields = ("method", "url", "headers", "body")
    _defaults = {"headers": (), "body": None}

    def header(self, name):
        # type: (str) -> Optional[str]
        return find_header(self.headers, name)

    def with_header(self, name, value):
        # type: (str, str) -> HttpRequest
        return replace(self, headers=_without_header(self.headers, name) + ((name, value),))

    def without_header(self, name):
        # type: (str) -> HttpRequest
        return replace(self, headers=_without_header(self.headers, name))

    def with_url(self, url):
        # type: (str) -> HttpRequest
        return replace(self, url=url)

    def with_body(self, body):
        # type: (Optional[bytes]) -> HttpRequest
        return replace(self, body=body)

# @end

# @block       http.response
# @summary     A received HTTP response whose body can be read as bytes, text or JSON any number of times.
# @versions    >=2.7
# @source      [1] https://docs.python.org/3/library/json.html#json.loads
# @quote       [1] "deserialize s (a str, bytes or bytearray instance containing a JSON document) to a Python object"
# @retrieved   2026-12-05
# @tests       tests/test_http.py
# @requirement SDKL-HTTP-003
class HttpResponse(Record):
    """status, headers (a tuple of (name, value) pairs) and body (bytes)."""

    _fields = ("status", "headers", "body")

    def header(self, name):
        # type: (str) -> Optional[str]
        return find_header(self.headers, name)

    def text(self):
        # type: () -> str
        return self.body.decode("utf-8")

    def json(self):
        # type: () -> Any
        text = self.text()
        return None if text == "" else json_loads(text)
# @end

# @block       http.url
# @summary     Builds a request URL: percent-encodes path parameters and appends query parameters in order, exactly like the TypeScript kit.
# @versions    >=2.7
# @source      [1] https://www.rfc-editor.org/rfc/rfc3986#section-2.1
# @quote       [1] "A percent-encoding mechanism is used to represent a data octet in a component when that octet's corresponding character is outside the allowed set or is being used as a delimiter of, or within, the component."
# @source      [2] https://docs.python.org/3/library/urllib.parse.html#urllib.parse.quote
# @quote       [2] "Replace special characters in string using the %xx escape."
# @source      [3] https://docs.python.org/3/library/urllib.parse.html#urllib.parse.urlencode
# @quote       [3] "Convert a mapping object or a sequence of two-element tuples, which may contain str or bytes objects, to a percent-encoded ASCII text string."
# @retrieved   2026-12-05
# @tests       tests/test_http.py
# @requirement SDKL-HTTP-002
_PLACEHOLDER = re.compile(r"\{([^{}]+)\}")
# Characters encodeURIComponent leaves alone in addition to Python's always-safe set.
_PATH_SAFE = "!'()*"


_MAX_EXACT_FLOAT = 1e15


def scalar(value):
    # type: (Union[str, int, float, bool, Decimal]) -> str
    """Writes a parameter value exactly like the TypeScript and Java kits: true/false, 2 (not 2.0), 1000 (not 1E+3)."""
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, float) and value.is_integer() and abs(value) < _MAX_EXACT_FLOAT:
        return text_type(int(value))
    if isinstance(value, float):
        return number_text(value)
    if isinstance(value, Decimal):
        return text_type(format(value, "f"))
    return text_type(value)


def _form(text):
    # type: (str) -> str
    # application/x-www-form-urlencoded as browsers write it: "~" is encoded, "*" is not.
    return quote_plus(text, safe="*").replace("~", "%7E")


def build_url(base, template, path_params, query):
    # type: (str, str, Mapping[str, Any], Sequence[Tuple[str, Any]]) -> str
    def substitute(match):
        # type: (Any) -> str
        name = match.group(1)
        if name not in path_params:
            raise ValueError("missing path parameter " + name)
        return quote(scalar(path_params[name]), safe=_PATH_SAFE)

    path = _PLACEHOLDER.sub(substitute, template)
    pairs = []
    for name, value in query:
        if value is None:
            continue
        items = value if isinstance(value, (list, tuple)) else [value]
        pairs.extend(_form(name) + "=" + _form(scalar(item)) for item in items)
    query_string = "&".join(pairs)
    return base.rstrip("/") + path + ("?" + query_string if query_string else "")
# @end
