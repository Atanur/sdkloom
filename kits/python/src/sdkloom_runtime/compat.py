# sdkloom Python kit: one runtime for Python 2.7 and 3.x.
# Plain classes and type comments instead of dataclasses and annotations, so the same files run everywhere.
from __future__ import absolute_import, division, unicode_literals

import json
import sys
import time
from collections import OrderedDict

try:  # for type checkers; Python 2.7 has no typing module
    from typing import TYPE_CHECKING, Any, NoReturn  # noqa: F401
except ImportError:  # pragma: no cover
    TYPE_CHECKING = False  # type: ignore[misc]

# @block       compat.py2
# @summary     The few names that differ between Python 2.7 and 3: text and integer types, urllib, a monotonic clock, and immutable records that replace dataclasses.
# @versions    >=2.7
# @source      [1] https://docs.python.org/2.7/library/urllib2.html
# @quote       [1] "The urllib2 module has been split across several modules in Python 3 named urllib.request and urllib.error."
# @source      [2] https://docs.python.org/2.7/library/time.html
# @quote       [2] "Return the time in seconds since the epoch as a floating point number."
# @retrieved   2026-12-05
# @tests       tests/test_compat.py
# @requirement SDKL-HTTP-004
PY2 = sys.version_info[0] == 2

if PY2:  # pragma: no cover - exercised by the Python 2.7 variant
    text_type = unicode  # noqa: F821
    string_types = (str, unicode)  # noqa: F821
    integer_types = (int, long)  # noqa: F821
    import urllib2 as _request
    from httplib import HTTPConnection, HTTPException, HTTPSConnection  # noqa: F401
    from urllib import quote as _quote, quote_plus as _quote_plus
    from urlparse import urljoin, urlsplit  # noqa: F401

    HTTPError = _request.HTTPError
    URLError = _request.URLError

    def to_text(value):
        # type: (Any) -> Any
        """A native str (bytes on 2.7, written without a u prefix) as text, read as UTF-8; anything else unchanged."""
        return value.decode("utf-8") if isinstance(value, str) else value

    def quote(text, safe):
        # type: (str, str) -> str
        # "~" is unreserved (RFC 3986); Python 3.7+ leaves it alone and so must 2.7.
        return _quote(to_text(text).encode("utf-8"), safe=(safe + "~").encode("ascii")).decode("ascii")

    def quote_plus(text, safe):
        # type: (str, str) -> str
        return _quote_plus(to_text(text).encode("utf-8"), safe=safe.encode("ascii")).decode("ascii")

    def monotonic():
        # type: () -> float
        return time.time()

else:
    text_type = str
    string_types = (str,)
    integer_types = (int,)
    import urllib.request as _request
    from http.client import HTTPConnection, HTTPException, HTTPSConnection  # noqa: F401
    from urllib.error import HTTPError, URLError  # noqa: F401
    from urllib.parse import quote, quote_plus, urljoin, urlsplit  # noqa: F401

    def to_text(value):
        # type: (Any) -> Any
        return value

    monotonic = time.monotonic

request = _request
# Dicts keep insertion order from Python 3.7 on; on 2.7 field order of JSON objects needs OrderedDict.
ordered_dict = OrderedDict if PY2 else dict


def _no_constant(name):
    # type: (str) -> object
    raise ValueError("invalid JSON: " + name)


def json_loads(text):
    # type: (str) -> object
    """json.loads that keeps the order of object fields on every version and, like JSON.parse, rejects NaN and Infinity."""
    if PY2:
        return json.loads(text, object_pairs_hook=OrderedDict, parse_constant=_no_constant)
    return json.loads(text, parse_constant=_no_constant)


def message_of(error):
    # type: (BaseException) -> str
    """The text of an exception, also on 2.7 when its message is non-ASCII bytes."""
    try:
        return text_type(error)
    except UnicodeError:  # pragma: no cover - Python 2.7
        return str(error).decode("utf-8", "replace")  # type: ignore[attr-defined]


def is_text(value):
    # type: (object) -> bool
    """A string; on 2.7 both unicode and native str, since callers write "abc" without a u prefix."""
    return isinstance(value, string_types)


def is_integer(value):
    # type: (object) -> bool
    return isinstance(value, integer_types) and not isinstance(value, bool)


def number_text(value):
    # type: (float) -> str
    """repr gives the shortest digits that round-trip in 2.7 and 3; str in 2.7 rounds to 12 digits."""
    return text_type(repr(value))


REDACTED = "[REDACTED]"
# Header names whose values are credentials; matched case-insensitively and never written to a repr or an error message.
SENSITIVE_HEADERS = frozenset(["authorization", "cookie", "set-cookie", "proxy-authorization", "x-api-key"])


def redact_headers(headers):
    # type: (object) -> object
    """Headers (pairs or a mapping) with the value of every sensitive header replaced by "[REDACTED]"."""
    if headers is None:
        return headers
    pairs = headers.items() if hasattr(headers, "items") else headers  # type: ignore
    try:
        redacted = [(name, REDACTED if name.lower() in SENSITIVE_HEADERS else value) for name, value in pairs]  # type: ignore
    except (TypeError, ValueError, AttributeError):
        return REDACTED  # not a header list we understand: show nothing rather than a credential
    return dict(redacted) if hasattr(headers, "items") else tuple(redacted)


def redacted_repr(value, names, secrets):
    # type: (object, tuple, tuple) -> str
    """Class(name=value, ...) over the named attributes of value; the ones in secrets show "[REDACTED]" unless unset."""
    shown = []
    for name in names:
        item = getattr(value, name)
        if name in secrets and item is not None and repr(item) != "UNSET":
            shown.append(name + "=" + REDACTED)
        else:
            shown.append(name + "=" + repr(item))
    return type(value).__name__ + "(" + ", ".join(shown) + ")"


class Record(object):
    """An immutable value with named fields, equality, hashing and repr; a dataclass(frozen=True) that also runs on 2.7.

    Subclasses list their fields in _fields and their defaults in _defaults; fields in _hidden are left out of
    equality, hashing and repr, like dataclasses.field(compare=False, repr=False). Fields in _secret show as
    "[REDACTED]" in repr, and the values of sensitive headers (Authorization, Cookie, ...) in fields listed in
    _header_fields do too.
    """

    __slots__ = ()
    if TYPE_CHECKING:  # pragma: no cover - for type checkers only: the fields named in _fields are set when the record is made

        def __getattr__(self, name):
            # type: (str) -> Any
            raise AttributeError(name)

    _fields = ()  # type: tuple
    _defaults = {}  # type: dict
    _hidden = ()  # type: tuple
    _secret = ()  # type: tuple
    _header_fields = ()  # type: tuple

    def __init__(self, *args, **kwargs):
        if len(args) > len(self._fields):
            raise TypeError(type(self).__name__ + " takes at most " + text_type(len(self._fields)) + " arguments")
        values = dict(zip(self._fields, args))
        for name, value in kwargs.items():
            if name not in self._fields:
                raise TypeError(type(self).__name__ + " got an unexpected argument " + name)
            if name in values:
                raise TypeError(type(self).__name__ + " got two values for " + name)
            values[name] = value
        for name in self._fields:
            if name not in values:
                if name not in self._defaults:
                    raise TypeError(type(self).__name__ + " is missing " + name)
                default = self._defaults[name]
                values[name] = default.make() if isinstance(default, _Factory) else default
            object.__setattr__(self, name, values[name])

    def __setattr__(self, name, value):
        raise AttributeError(type(self).__name__ + " is immutable; use replace()")

    def __delattr__(self, name):
        raise AttributeError(type(self).__name__ + " is immutable")

    def _values(self):
        return tuple(getattr(self, name) for name in self._fields)

    def _compared(self):
        return tuple(getattr(self, name) for name in self._fields if name not in self._hidden)

    def __eq__(self, other):
        return type(other) is type(self) and other._compared() == self._compared()

    def __ne__(self, other):
        return not self == other

    def __hash__(self):
        return hash((type(self).__name__,) + self._compared())

    def __repr__(self):
        shown = [name for name in self._fields if name not in self._hidden]
        parts = []
        for name in shown:
            item = getattr(self, name)
            if name in self._header_fields:
                item = redact_headers(item)
            parts.append(name + "=" + (REDACTED if name in self._secret and item is not None else repr(item)))
        return type(self).__name__ + "(" + ", ".join(parts) + ")"


class _Factory(object):
    __slots__ = ("make",)

    def __init__(self, make):
        self.make = make


def factory(make):
    """A default built fresh for every instance, like dataclasses.field(default_factory=...)."""
    return _Factory(make)


def replace(value, **changes):
    """dataclasses.replace for Record (and for dataclasses on Python 3)."""
    if isinstance(value, Record):
        values = dict(zip(value._fields, value._values()))
        values.update(changes)
        return type(value)(**values)
    import dataclasses  # Python 3 only: generated models of the default package are dataclasses

    return dataclasses.replace(value, **changes)


def raise_from(error, cause):
    # type: (BaseException, BaseException) -> NoReturn
    """`raise error from cause`, which is a syntax error on 2.7."""
    error.__cause__ = cause
    error.__suppress_context__ = True
    raise error
# @end
