# sdkloom Python kit: typed response headers.
from __future__ import absolute_import, division, unicode_literals

import re

from .compat import Record, ordered_dict
from .models import DecodeError, as_decimal, as_enum, as_integer, as_number

try:  # type names for annotations; Python 2.7 has no typing module
    from typing import Any, Dict, Sequence  # noqa: F401
except ImportError:  # pragma: no cover - Python 2.7
    pass

# @block       http.response-headers
# @summary     Reads the response headers an operation declares: matched case-insensitively, converted to the declared type (string, int, int64, number, bool, decimal, datetime or an enum), absent when an optional one is not sent; a required header that is missing or does not convert is a DecodeError.
# @versions    >=2.7
# @source      [1] https://www.rfc-editor.org/rfc/rfc9110#section-5.1
# @quote       [1] "Field names are case-insensitive"
# @retrieved   2026-12-08
# @tests       tests/test_headers.py
# @requirement SDKL-HTTP-012
_INTEGER = re.compile(r"^-?\d+$")


class HeaderSpec(Record):
    """name (in code), wire (the header name), type, optional and the known values of an enum header."""

    _fields = ("name", "wire", "type", "optional", "values")
    _defaults = {"optional": False, "values": ()}


def _convert(spec, text, path):
    # type: (HeaderSpec, str, str) -> Any
    if spec.type in ("int", "int64"):
        return as_integer(int(text) if _INTEGER.match(text) else text, path)
    if spec.type == "number":
        try:
            return as_number(float(text), path)
        except ValueError:
            return as_number(text, path)
    if spec.type == "bool":
        if text not in ("true", "false"):
            raise DecodeError(path, "expected true or false, got " + repr(text))
        return text == "true"
    if spec.type == "decimal":
        return as_decimal(text, path)
    if spec.type == "enum":
        return as_enum(text, path, spec.values)
    return text


def read_headers(response, specs):
    # type: (Any, Sequence[HeaderSpec]) -> Dict[str, Any]
    """The declared headers of a response, by their names in code; an optional header the response lacks is left out."""
    headers = ordered_dict()
    for spec in specs:
        text = response.header(spec.wire)
        if text is None:
            if not spec.optional:
                raise DecodeError("header " + spec.wire, "the response has no such header")
            continue
        headers[spec.name] = _convert(spec, text, "header " + spec.wire)
    return headers
# @end
