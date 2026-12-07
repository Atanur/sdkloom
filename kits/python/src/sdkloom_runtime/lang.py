# sdkloom Python kit: JavaScript semantics that transpiled middleware relies on.
from __future__ import absolute_import, division, unicode_literals

import base64
import binascii
import hashlib
import hmac
import math
import re
import uuid
from decimal import Decimal

from .compat import integer_types, is_text, message_of, number_text, quote, text_type, to_text

try:  # type names for type checkers; Python 2.7 has no typing module
    from typing import Any, Union  # noqa: F401

    Number = Union[int, float]
except ImportError:  # pragma: no cover
    pass

# math.inf and math.nan need Python 3.5.
_INF = float("inf")
_NAN = float("nan")

# @block       lang.js
# @summary     String(value), Number(text), btoa(text), encodeURIComponent(text), ===, /, **, the % remainder, error.message and JSON field reads with JavaScript's results, so transpiled middleware behaves like its TypeScript source, and the string and array methods split, indexOf, slice, trim, case mapping, replace, join and toSorted (UTF-16 positions, JavaScript white space).
# @versions    >=2.7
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
# @source      [6] https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/String/slice
# @quote       [6] "The slice() method of String values extracts a section of this string and returns it as a new string, without modifying the original string."
# @source      [7] https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/String/trim
# @quote       [7] "The trim() method of String values removes whitespace from both ends of this string and returns a new string, without modifying the original string."
# @source      [8] https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Array/toSorted
# @quote       [8] "The toSorted() method of Array instances is the copying version of the sort() method."
# @retrieved   2026-12-07
# @tests       tests/test_lang.py
# @requirement SDKL-XPILE-001
_MAX_PLAIN = 1e21
_MIN_PLAIN = 1e-6
_DECIMAL = re.compile(r"^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$")


def _number_to_string(value):
    # type: (float) -> str
    if math.isnan(value):
        return "NaN"
    if math.isinf(value):
        return "Infinity" if value > 0 else "-Infinity"
    if value == 0:
        return "0"
    if value.is_integer() and abs(value) < _MAX_PLAIN:
        # The shortest digits padded with zeros, like JavaScript: 87003261217788850, not 87003261217788848.
        return text_type(int(Decimal(number_text(value))))
    if abs(value) >= _MAX_PLAIN or abs(value) < _MIN_PLAIN:
        mantissa, _, exponent = number_text(value).partition("e")
        sign = "-" if exponent.startswith("-") else "+"
        return mantissa + "e" + sign + exponent.lstrip("+-").lstrip("0")
    # repr gives the shortest digits that round-trip, like JavaScript; only the notation differs.
    return text_type(format(Decimal(number_text(value)), "f"))


def js_str(value):
    # type: (Any) -> str
    """String(value) as JavaScript writes it. Absent values (None) become "null"."""
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, integer_types):
        return text_type(value)
    if isinstance(value, float):
        return _number_to_string(value)
    if is_text(value):
        return text_type(to_text(value))
    if isinstance(value, (list, tuple)):
        return ",".join("" if item is None else js_str(item) for item in value)
    return "[object Object]"


def js_number(text):
    # type: (Any) -> Number
    """Number(text) as JavaScript parses it: trimmed, "" is 0, hex is allowed, anything else is NaN."""
    stripped = js_str(text).strip()
    if stripped == "":
        return 0
    if re.match(r"^0[xX][0-9a-fA-F]+$", stripped):
        return int(stripped, 16)
    if stripped in ("Infinity", "+Infinity", "-Infinity"):
        return -_INF if stripped.startswith("-") else _INF
    if not _DECIMAL.match(stripped):
        return _NAN
    number = float(stripped)
    return int(number) if number.is_integer() and abs(number) < _MAX_PLAIN and not re.search(r"[.eE]", stripped) else number


def js_mod(left, right):
    # type: (Number, Number) -> Number
    """a % b as JavaScript computes it: the result takes the sign of the dividend."""
    if right == 0:
        return _NAN
    if isinstance(left, integer_types) and isinstance(right, integer_types):
        remainder = abs(left) % abs(right)
        return -remainder if left < 0 else remainder
    return math.fmod(left, right)


def js_btoa(text):
    # type: (str) -> str
    """btoa(text): Base64 of a string whose characters each fit in one byte, like JavaScript."""
    if any(ord(char) > 0xFF for char in text):
        raise ValueError("InvalidCharacterError: the string contains a character that does not fit in a single byte")
    return base64.b64encode(text.encode("latin-1")).decode("ascii")


def js_encode_uri_component(text):
    # type: (str) -> str
    """encodeURIComponent(text): letters, digits and - _ . ! ~ * ' ( ) stay; everything else is UTF-8 percent-encoded."""
    return quote(text, safe="!'()*")


def js_same(left, right):
    # type: (Any, Any) -> bool
    """left === right: booleans never equal numbers, numbers compare by value, None equals None."""
    if isinstance(left, bool) or isinstance(right, bool):
        return isinstance(left, bool) and isinstance(right, bool) and left == right
    return bool(left == right)


def js_div(left, right):
    # type: (Number, Number) -> Number
    """left / right with IEEE results: division by zero gives Infinity or NaN instead of an error."""
    if right == 0:
        if left == 0 or (isinstance(left, float) and math.isnan(left)):
            return _NAN
        negative = (left < 0) != (math.copysign(1.0, right) < 0)
        return -_INF if negative else _INF
    return left / right


def js_pow(base, exponent):
    # type: (Number, Number) -> Number
    """base ** exponent as JavaScript computes it: 0 ** -1 is Infinity and roots of negatives are NaN, not errors."""
    try:
        result = base ** exponent
    except ZeroDivisionError:
        return _INF
    except OverflowError:
        return _INF
    except ValueError:  # Python 2.7: a negative base with a fractional exponent
        return _NAN
    return _NAN if isinstance(result, complex) else result


def js_message(error):
    # type: (BaseException) -> str
    """error.message: the text of a caught error, also when it is not ASCII on Python 2.7."""
    return message_of(error)


def js_get(value, name):
    # type: (Any, str) -> Any
    """value.name for a JSON value: a missing field is None; reading from null fails like JavaScript."""
    if value is None:
        raise TypeError("Cannot read properties of null (reading '" + name + "')")
    if isinstance(value, dict):
        return value.get(name)
    return None


# String and array methods. JavaScript counts string positions in UTF-16 code units, Python in code points: positions are
# converted here, so an astral character (an emoji) counts as two, like in JavaScript.
# What String.prototype.trim removes: white space and line terminators.
_JS_SPACE = "\t\n\x0b\x0c\r \xa0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff"

try:  # Python 2.7 has unichr
    _chr = unichr  # type: ignore  # noqa: F821
except NameError:  # pragma: no cover
    _chr = chr


def _units(text):
    # type: (str) -> list
    """The UTF-16 code units of text; a TypeError when it is not a string."""
    if not is_text(text):
        raise TypeError(js_str(text) + " is not a string")
    units = []
    for char in text:
        code = ord(char)
        if code > 0xFFFF:
            code -= 0x10000
            units.append(0xD800 + (code >> 10))
            units.append(0xDC00 + (code & 0x3FF))
        else:
            units.append(code)
    return units


def _from_units(units):
    # type: (list) -> str
    chars = []
    index = 0
    while index < len(units):
        unit = units[index]
        following = units[index + 1] if index + 1 < len(units) else 0
        if 0xD800 <= unit < 0xDC00 and 0xDC00 <= following < 0xE000:
            chars.append(_chr(0x10000 + ((unit - 0xD800) << 10) + (following - 0xDC00)))
            index += 2
        else:
            chars.append(_chr(unit))
            index += 1
    return "".join(chars)


def js_len(text):
    # type: (str) -> int
    """text.length: the number of UTF-16 code units."""
    return len(_units(text))


def js_index_of(text, search):
    # type: (str, str) -> int
    """text.indexOf(search): the position in UTF-16 code units of the first match, -1 without one."""
    found = text.find(search)
    return -1 if found < 0 else len(_units(text[:found]))


def js_slice(text, start, end=None):
    # type: (str, int, Any) -> str
    """text.slice(start, end): negative positions count from the end, both are kept inside the text."""
    units = _units(text)
    size = len(units)
    first = max(size + start, 0) if start < 0 else min(start, size)
    last = size if end is None else (max(size + end, 0) if end < 0 else min(end, size))
    return _from_units(units[first:last])


def js_trim(text):
    # type: (str) -> str
    """text.trim(): strips JavaScript's white space and line terminators from both ends."""
    return text.strip(_JS_SPACE)


def js_sort_strings(items):
    # type: (list) -> list
    """items.toSorted() for strings: a new list in UTF-16 code unit order; anything else but a string fails."""
    return sorted(items, key=_units)


def js_sort_numbers(items, descending):
    # type: (list, bool) -> list
    """items.toSorted((a, b) => a - b), or (a, b) => b - a when descending: a new list; anything else but a number fails."""
    for item in items:
        if isinstance(item, bool) or not isinstance(item, (float,) + integer_types):
            raise TypeError(js_str(item) + " is not a number")
    return sorted(items, reverse=descending)
# @end

# @block       middleware.helpers
# @summary     random_uuid makes a version 4 UUID from the operating system's random source; the HMAC helpers sign UTF-8 text with a UTF-8 key, in hex or Base64.
# @versions    >=2.7
# @source      [1] https://docs.python.org/3/library/uuid.html#uuid.uuid4
# @quote       [1] "uuid4() creates a random UUID."
# @source      [2] https://docs.python.org/3/library/hmac.html#hmac.new
# @quote       [2] "Return a new hmac object."
# @retrieved   2026-12-06
# @tests       tests/test_lang.py
# @requirement SDKL-HELP-001


def js_random_uuid():
    # type: () -> str
    """randomUUID(): a random version 4 UUID in lower case."""
    return text_type(uuid.uuid4())


def _hmac_sha256(key, text):
    # type: (str, str) -> bytes
    return hmac.new(to_text(key).encode("utf-8"), to_text(text).encode("utf-8"), hashlib.sha256).digest()


def js_hmac_sha256_hex(key, text):
    # type: (str, str) -> str
    """hmacSha256Hex(key, text): HMAC-SHA256 of UTF-8 text with a UTF-8 key, in lower-case hex."""
    return text_type(binascii.hexlify(_hmac_sha256(key, text)).decode("ascii"))


def js_hmac_sha256_base64(key, text):
    # type: (str, str) -> str
    """hmacSha256Base64(key, text): HMAC-SHA256 of UTF-8 text with a UTF-8 key, in Base64."""
    return base64.b64encode(_hmac_sha256(key, text)).decode("ascii")
# @end
