# sdkloom Python kit: JavaScript semantics that transpiled middleware relies on.
from __future__ import annotations

import base64
import math
import re
from decimal import Decimal
from typing import Any, Union

Number = Union[int, float]

# @block       lang.js
# @summary     String(value), Number(text), btoa(text), ===, /, **, the % remainder and JSON field reads with JavaScript's results, so transpiled middleware behaves like its TypeScript source.
# @versions    >=3.8
# @source      [1] https://tc39.es/ecma262/multipage/abstract-operations.html#sec-tostring
# @quote       [1] "The abstract operation ToString takes argument arg (an ECMAScript language value) and returns either a normal completion containing a String or a throw completion."
# @source      [2] https://tc39.es/ecma262/multipage/ecmascript-data-types-and-values.html#sec-numeric-types-number-tostring
# @quote       [2] "The abstract operation Number::toString takes arguments x (a Number) and radix (an integer in the inclusive interval from 2 to 36) and returns a String."
# @source      [3] https://tc39.es/ecma262/multipage/abstract-operations.html#sec-stringtonumber
# @quote       [3] "The abstract operation StringToNumber specifies how to convert a String value to a Number value, using the following grammar."
# @source      [4] https://tc39.es/ecma262/multipage/ecmascript-data-types-and-values.html#sec-numeric-types-number-remainder
# @quote       [4] "The sign of the result is the sign of the dividend."
# @source      [5] https://developer.mozilla.org/en-US/docs/Web/API/Window/btoa
# @quote       [5] "The string contained a character that did not fit in a single byte."
# @retrieved   2026-12-05
# @tests       tests/test_lang.py
# @requirement SDKL-XPILE-001
_MAX_PLAIN = 1e21
_MIN_PLAIN = 1e-6
_DECIMAL = re.compile(r"^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$")


def _number_to_string(value: float) -> str:
    if math.isnan(value):
        return "NaN"
    if math.isinf(value):
        return "Infinity" if value > 0 else "-Infinity"
    if value == 0:
        return "0"
    if value.is_integer() and abs(value) < _MAX_PLAIN:
        return str(int(value))
    if abs(value) >= _MAX_PLAIN or abs(value) < _MIN_PLAIN:
        mantissa, _, exponent = repr(value).partition("e")
        sign = "-" if exponent.startswith("-") else "+"
        return mantissa + "e" + sign + exponent.lstrip("+-").lstrip("0")
    # repr gives the shortest digits that round-trip, like JavaScript; only the notation differs.
    return format(Decimal(repr(value)), "f")


def js_str(value: Any) -> str:
    """String(value) as JavaScript writes it. Absent values (None) become "null"."""
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, int):
        return str(value)
    if isinstance(value, float):
        return _number_to_string(value)
    if isinstance(value, str):
        return value
    if isinstance(value, (list, tuple)):
        return ",".join("" if item is None else js_str(item) for item in value)
    return "[object Object]"


def js_number(text: Any) -> Number:
    """Number(text) as JavaScript parses it: trimmed, "" is 0, hex is allowed, anything else is NaN."""
    stripped = js_str(text).strip()
    if stripped == "":
        return 0
    if re.match(r"^0[xX][0-9a-fA-F]+$", stripped):
        return int(stripped, 16)
    if stripped in ("Infinity", "+Infinity", "-Infinity"):
        return -math.inf if stripped.startswith("-") else math.inf
    if not _DECIMAL.match(stripped):
        return math.nan
    number = float(stripped)
    return int(number) if number.is_integer() and abs(number) < _MAX_PLAIN and not re.search(r"[.eE]", stripped) else number


def js_mod(left: Number, right: Number) -> Number:
    """a % b as JavaScript computes it: the result takes the sign of the dividend."""
    if right == 0:
        return math.nan
    if isinstance(left, int) and isinstance(right, int):
        remainder = abs(left) % abs(right)
        return -remainder if left < 0 else remainder
    return math.fmod(left, right)


def js_btoa(text: str) -> str:
    """btoa(text): Base64 of a string whose characters each fit in one byte, like JavaScript."""
    if any(ord(char) > 0xFF for char in text):
        raise ValueError("InvalidCharacterError: the string contains a character that does not fit in a single byte")
    return base64.b64encode(text.encode("latin-1")).decode("ascii")


def js_same(left: Any, right: Any) -> bool:
    """left === right: booleans never equal numbers, numbers compare by value, None equals None."""
    if isinstance(left, bool) or isinstance(right, bool):
        return isinstance(left, bool) and isinstance(right, bool) and left == right
    return bool(left == right)


def js_div(left: Number, right: Number) -> Number:
    """left / right with IEEE results: division by zero gives Infinity or NaN instead of an error."""
    if right == 0:
        if left == 0 or (isinstance(left, float) and math.isnan(left)):
            return math.nan
        negative = (left < 0) != (math.copysign(1.0, right) < 0)
        return -math.inf if negative else math.inf
    return left / right


def js_pow(base: Number, exponent: Number) -> Number:
    """base ** exponent as JavaScript computes it: 0 ** -1 is Infinity and roots of negatives are NaN, not errors."""
    try:
        result = base ** exponent
    except ZeroDivisionError:
        return math.inf
    except OverflowError:
        return math.inf
    return math.nan if isinstance(result, complex) else result


def js_get(value: Any, name: str) -> Any:
    """value.name for a JSON value: a missing field is None; reading from null fails like JavaScript."""
    if value is None:
        raise TypeError("Cannot read properties of null (reading '" + name + "')")
    if isinstance(value, dict):
        return value.get(name)
    return None
# @end
