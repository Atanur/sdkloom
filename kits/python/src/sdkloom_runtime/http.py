# sdkloom Python kit: HTTP request and response values, URL building.
from __future__ import absolute_import, division, unicode_literals

import re
from decimal import Decimal

from .compat import Record, json_loads, quote, quote_plus, replace, text_type, to_text
from .lang import js_str

try:  # type names for annotations in generated code and type checkers; Python 2.7 has no typing module
    from typing import Any, Iterable, Iterator, Mapping, Optional, Sequence, Tuple, Union  # noqa: F401
except ImportError:  # pragma: no cover
    pass

# @block       http.request
# @summary     An immutable HTTP request whose header names are matched case-insensitively. Its body is bytes or a StreamBody: chunks read once, as the transport sends them, never collected in memory; reading a StreamBody a second time (a retry) raises instead of sending an empty body.
# @versions    >=2.7
# @source      [1] https://www.rfc-editor.org/rfc/rfc9110#section-5.1
# @quote       [1] "Field names are case-insensitive"
# @source      [2] https://docs.python.org/3/glossary.html#term-iterator
# @quote       [2] "At this point, the iterator object is exhausted and any further calls to its __next__() method just raise StopIteration again."
# @retrieved   2026-12-11
# @tests       tests/test_http.py
# @tests       tests/test_transport.py
# @requirement SDKL-HTTP-001
# @requirement SDKL-HTTP-014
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


class StreamConsumedError(RuntimeError):
    """A streamed request body was read a second time: its chunks were already sent and cannot be sent again."""


class StreamBody(object):
    """A request body sent chunk by chunk as it is read from an iterable of bytes (a generator, a file opened in binary
    mode, ...). It is read once: the transport sends each chunk as it comes, so the body is never held in memory, and a
    second read (a retry of a request whose body was already sent) raises StreamConsumedError."""

    def __init__(self, chunks):
        # type: (Iterable[bytes]) -> None
        self._chunks = chunks
        self._read = False

    def __iter__(self):
        # type: () -> Iterator[bytes]
        if self._read:
            raise StreamConsumedError("a streamed request body can be sent once; it was already read (a retry cannot send it again)")
        self._read = True
        return iter(self._chunks)

    def __repr__(self):
        # type: () -> str
        return "StreamBody(...)"


class HttpRequest(Record):
    """method, url, headers (a tuple of (name, value) pairs) and body (bytes, a StreamBody or None)."""

    _fields = ("method", "url", "headers", "body")
    _defaults = {"headers": (), "body": None}
    _header_fields = ("headers",)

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
        # type: (Union[bytes, StreamBody, None]) -> HttpRequest
        return replace(self, body=body)

    def text(self):
        # type: () -> str
        """The body as UTF-8 text, "" without one; a streamed body cannot be read without consuming it, so it raises."""
        if self.body is None:
            return ""
        if isinstance(self.body, StreamBody):
            raise StreamConsumedError("the request body is a stream; it cannot be read as text")
        return self.body.decode("utf-8") if self.body else ""

# @end

# @block       http.response
# @summary     A received HTTP response whose body can be read as bytes, text or JSON any number of times, or chunk by chunk as it arrives when the transport streamed it (an event stream or a stream result), without holding it in memory.
# @versions    >=2.7
# @source      [1] https://docs.python.org/3/library/json.html#json.loads
# @quote       [1] "deserialize s (a str, bytes or bytearray instance containing a JSON document) to a Python object"
# @retrieved   2026-12-05
# @tests       tests/test_http.py
# @requirement SDKL-HTTP-003
class HttpResponse(Record):
    """status, headers (a tuple of (name, value) pairs) and body (bytes).

    A streamed response (an event stream or a stream result) has an empty body and its bytes in stream, an iterator of
    chunks that is read once, as they arrive.
    """

    _fields = ("status", "headers", "body", "stream")
    _defaults = {"stream": None}
    _hidden = ("stream",)
    _header_fields = ("headers",)

    def chunks(self):
        # type: () -> Iterator[bytes]
        """The body as it arrives: the stream's chunks, or the buffered body as one chunk."""
        if self.stream is None:
            return iter([self.body])
        return iter(self.stream)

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
# @summary     Builds a request URL: percent-encodes path parameters and appends query parameters in order, exactly like the TypeScript kit. A path parameter of "." or ".." is refused with an ArgumentError: URL parsers read it as a step up the path, even percent-encoded. A {+name} placeholder (RFC 6570 reserved expansion, limited to "/") takes a value that spans segments, each encoded on its own.
# @versions    >=2.7
# @source      [1] https://www.rfc-editor.org/rfc/rfc3986#section-2.1
# @quote       [1] "A percent-encoding mechanism is used to represent a data octet in a component when that octet's corresponding character is outside the allowed set or is being used as a delimiter of, or within, the component."
# @source      [2] https://docs.python.org/3/library/urllib.parse.html#urllib.parse.quote
# @quote       [2] "Replace special characters in string using the %xx escape."
# @source      [3] https://docs.python.org/3/library/urllib.parse.html#urllib.parse.urlencode
# @quote       [3] "Convert a mapping object or a sequence of two-element tuples, which may contain str or bytes objects, to a percent-encoded ASCII text string."
# @source      [4] https://www.rfc-editor.org/rfc/rfc3986#section-3.3
# @quote       [4] "also known as dot-segments, are defined for relative reference within the path name hierarchy."
# @source      [5] https://www.rfc-editor.org/rfc/rfc6570#section-3.2.3
# @quote       [5] "is identical to simple string expansion except that the substituted values may also contain pct-encoded triplets and characters in the reserved set."
# @retrieved   2026-12-05
# @tests       tests/test_http.py
# @requirement SDKL-HTTP-002
_PLACEHOLDER = re.compile(r"\{([^{}]+)\}")
# Characters encodeURIComponent leaves alone in addition to Python's always-safe set.
_PATH_SAFE = "!'()*"



def scalar(value):
    # type: (Union[str, int, float, bool, Decimal]) -> str
    """Writes a parameter value exactly like the TypeScript and Java kits: true/false, 2 (not 2.0), 1000 (not 1E+3)."""
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, float):
        # String(number) as JavaScript writes it: 2 (not 2.0), 1e-7 (not 1e-07), the shortest digits.
        return js_str(value)
    if isinstance(value, Decimal):
        return text_type(format(value, "f"))
    return text_type(to_text(value))


def form_text(text):
    # type: (str) -> str
    # application/x-www-form-urlencoded as browsers write it: "~" is encoded, "*" is not.
    return quote_plus(text, safe="*").replace("~", "%7E")


class ArgumentError(ValueError):
    """A call argument the SDK cannot send, found before any request is made."""

    name = "ArgumentError"


def path_segment(name, value):
    # type: (str, Any) -> str
    """A path parameter as one encoded segment.

    "." and ".." are refused: URL parsers treat them, even percent-encoded, as steps up the path.
    """
    text = scalar(value)
    if text in (".", ".."):
        raise ArgumentError('path parameter ' + name + ' cannot be "' + text + '": a URL would read it as a step up the path')
    return quote(text, safe=_PATH_SAFE)


def build_url(base, template, path_params, query):
    # type: (str, str, Mapping[str, Any], Sequence[Tuple[str, Any]]) -> str
    def substitute(match):
        # type: (Any) -> str
        # {+name} (RFC 6570 reserved expansion, limited to "/"): the value may span segments, each encoded on its own.
        reserved = match.group(1).startswith("+")
        name = match.group(1)[1:] if reserved else match.group(1)
        if name not in path_params:
            raise ArgumentError("missing path parameter " + name)
        if reserved:
            return "/".join(path_segment(name, segment) for segment in scalar(path_params[name]).split("/"))
        return path_segment(name, path_params[name])

    path = _PLACEHOLDER.sub(substitute, template)
    pairs = []  # type: list
    for name, value in query:
        if value is None:
            continue
        items = value if isinstance(value, (list, tuple)) else [value]
        pairs.extend(form_text(name) + "=" + form_text(scalar(item)) for item in items)
    query_string = "&".join(pairs)
    return base.rstrip("/") + path + ("?" + query_string if query_string else "")
# @end
