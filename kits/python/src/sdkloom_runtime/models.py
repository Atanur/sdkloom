# sdkloom Python kit: decoding and encoding JSON values.
from __future__ import absolute_import, division, unicode_literals

import base64 as _base64
import json as _json
import re
from decimal import Decimal

from .compat import TYPE_CHECKING, integer_types, is_text, number_text, ordered_dict, text_type, to_text

try:  # type names for annotations in generated code and type checkers; Python 2.7 has no typing module
    from typing import Any, Callable, Dict, List, Mapping, Sequence, TypeVar  # noqa: F401

    T = TypeVar("T")
except ImportError:  # pragma: no cover
    pass

# @block       models.decode
# @summary     Checks decoded JSON against the expected type; keeps object fields and enum values it does not know. Absent optional fields are UNSET, null is None. Null for an optional field that cannot be null reads as absent: many servers send null for a field they leave out.
# @versions    >=2.7
# @source      [1] https://www.rfc-editor.org/rfc/rfc8259#section-4
# @quote       [1] "An object structure is represented as a pair of curly brackets surrounding zero or more name/value pairs (or members)."
# @source      [2] https://docs.python.org/3/library/decimal.html
# @quote       [2] "The decimal module provides support for fast correctly rounded decimal floating-point arithmetic."
# @retrieved   2026-12-05
# @tests       tests/test_models.py
# @requirement SDKL-JSON-001
# @requirement SDKL-JSON-002
# @requirement SDKL-JSON-003
if TYPE_CHECKING:
    Decoder = Callable[[Any, str], T]
else:
    try:
        Decoder = Callable[[Any, str], T]
    except NameError:  # pragma: no cover - Python 2.7
        Decoder = object


class _Unset(object):
    """Marks a field that was not sent. Falsy, so `if value:` treats it like None."""

    _instance = None

    def __new__(cls):
        # type: () -> _Unset
        if cls._instance is None:
            cls._instance = super(_Unset, cls).__new__(cls)
        return cls._instance

    def __bool__(self):
        # type: () -> bool
        return False

    __nonzero__ = __bool__  # Python 2.7

    def __repr__(self):
        # type: () -> str
        return "UNSET"

    def __copy__(self):
        # type: () -> _Unset
        return self

    def __deepcopy__(self, memo):
        # type: (Any) -> _Unset
        return self


UNSET = _Unset()  # type: Any


class DecodeError(ValueError):
    def __init__(self, path, message):
        # type: (str, str) -> None
        super(DecodeError, self).__init__(path + ": " + message)
        self.path = path


def _describe(value):
    # type: (Any) -> str
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "boolean " + ("true" if value else "false")
    if is_text(value):
        return "string " + text_type(_json.dumps(value, ensure_ascii=False))
    if isinstance(value, float):
        return "number " + number_text(value)
    if isinstance(value, integer_types):
        return "number " + text_type(value)
    if isinstance(value, list):
        return "array"
    return "object"


def _mismatch(path, expected, value):
    # type: (str, str, Any) -> DecodeError
    return DecodeError(path, "expected " + expected + ", got " + _describe(value))


_DECIMAL = re.compile(r"^-?\d+(\.\d+)?$")


def json_kind(value):
    # type: (Any) -> str
    """What JSON calls a value (a oneOf is read, and written, by it): models count as objects, bool is not a number."""
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "boolean"
    if is_text(value):
        return "string"
    if _is_number(value):
        return "number"
    if isinstance(value, (list, tuple)):
        return "array"
    if isinstance(value, dict) or hasattr(value, "to_json"):
        return "object"
    return "other"


def one_of_mismatch(path, kinds, value):
    # type: (str, Sequence[str], Any) -> DecodeError
    """The error for a value whose JSON kind is none of a oneOf's variants."""
    return _mismatch(path, "a value of one of these JSON kinds: " + ", ".join(kinds), value)


def as_object(value, path):
    # type: (Any, str) -> Dict[str, Any]
    if not isinstance(value, dict):
        raise _mismatch(path, "an object", value)
    return value


def as_string(value, path):
    # type: (Any, str) -> str
    if not is_text(value):
        raise _mismatch(path, "a string", value)
    return value


def _is_number(value):
    # type: (Any) -> bool
    return isinstance(value, integer_types + (float,)) and not isinstance(value, bool)


def as_number(value, path):
    # type: (Any, str) -> float
    if not _is_number(value):
        raise _mismatch(path, "a number", value)
    return value


_INT64_LIMIT = 2 ** 63


def as_integer(value, path):
    # type: (Any, str) -> int
    """A whole JSON number that fits 64 bits (-2**63 to 2**63 - 1), as the exact int: no digit goes through a float."""
    if _is_number(value) and (isinstance(value, integer_types) or float(value).is_integer()):
        number = int(value)
        if -_INT64_LIMIT <= number < _INT64_LIMIT:
            return number
    raise _mismatch(path, "an integer", value)


def as_boolean(value, path):
    # type: (Any, str) -> bool
    if not isinstance(value, bool):
        raise _mismatch(path, "a boolean", value)
    return value


def as_decimal(value, path):
    # type: (Any, str) -> Decimal
    """Decimals travel as strings to keep every digit; plain JSON numbers are accepted too."""
    if _is_number(value):
        return Decimal(number_text(value) if isinstance(value, float) else text_type(value))
    if is_text(value) and _DECIMAL.match(value):
        return Decimal(value)
    raise _mismatch(path, "a decimal", value)


def as_enum(value, path, known):
    # type: (Any, str, Sequence[str]) -> str
    """Any string is accepted so a value added by the server later does not break the SDK."""
    if not is_text(value):
        raise _mismatch(path, "one of " + ", ".join(known), value)
    return value


def as_list(value, path, item):
    # type: (Any, str, Decoder[T]) -> List[T]
    if not isinstance(value, list):
        raise _mismatch(path, "an array", value)
    return [item(entry, path + "[" + text_type(index) + "]") for index, entry in enumerate(value)]  # type: ignore[no-any-return]


def as_map(value, path, item):
    # type: (Any, str, Decoder[T]) -> Dict[str, T]
    return ordered_dict((key, item(entry, path + "." + key)) for key, entry in as_object(value, path).items())


def field(obj, name, path, decode, optional, nullable):
    # type: (Mapping[str, Any], str, str, Decoder[T], bool, bool) -> Any
    """Reads one field: absent is allowed only when optional (UNSET), null when nullable (None).

    Many servers send null for a field they leave out, so null for an optional field that cannot be null is UNSET.
    """
    field_path = path + "." + name
    if name not in obj:
        if optional:
            return UNSET
        raise DecodeError(field_path, "is required")
    value = obj[name]
    if value is None and nullable:
        return None
    if value is None and optional:
        return UNSET
    return decode(value, field_path)
# @end


# @block       models.scalars
# @summary     Decoders for the scalars JSON has no type for: RFC 3339 date-time and full-date, UUIDs in 8-4-4-4-12 hex form, bytes as RFC 4648 base64 (padding optional on read, always written), and any JSON value kept as received. They are strings (bytes for base64) in Python and are validated when read, never when sent.
# @versions    >=2.7
# @source      [1] https://www.rfc-editor.org/rfc/rfc3339#section-5.6
# @quote       [1] "date-time       = full-date "T" full-time"
# @source      [2] https://www.rfc-editor.org/rfc/rfc4648#section-4
# @quote       [2] "The Base 64 encoding is designed to represent arbitrary sequences of octets in a form that allows the use of both upper- and lowercase letters but that need not be human readable."
# @source      [3] https://docs.python.org/3/library/base64.html#base64.b64decode
# @quote       [3] "Decode the Base64 encoded bytes-like object or ASCII string s and return the decoded bytes."
# @retrieved   2026-12-11
# @tests       tests/test_models.py
# @requirement SDKL-JSON-001
_DATE = re.compile(r"([0-9]{4})-([0-9]{2})-([0-9]{2})\Z")
_DATE_TIME = re.compile(
    r"([0-9]{4})-([0-9]{2})-([0-9]{2})[Tt]([0-9]{2}):([0-9]{2}):([0-9]{2})(?:\.[0-9]+)?(?:[Zz]|[+-]([0-9]{2}):([0-9]{2}))\Z"
)
_UUID = re.compile(r"[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}\Z")
_BASE64 = re.compile(r"[A-Za-z0-9+/]*\Z")


def _valid_date(year, month, day):
    # type: (int, int, int) -> bool
    if not 1 <= month <= 12:
        return False
    leap = year % 4 == 0 and (year % 100 != 0 or year % 400 == 0)
    last = (31, 29 if leap else 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31)[month - 1]
    return 1 <= day <= last


def as_date(value, path):
    # type: (Any, str) -> str
    """An RFC 3339 full-date (YYYY-MM-DD), kept as the string it came as."""
    found = _DATE.match(value) if is_text(value) else None
    if found is None or not _valid_date(int(found.group(1)), int(found.group(2)), int(found.group(3))):
        raise _mismatch(path, "an RFC 3339 full-date", value)
    return value  # type: ignore[no-any-return]


def as_datetime(value, path):
    # type: (Any, str) -> str
    """An RFC 3339 date-time, kept as the string it came as (a leap second, :60, is allowed)."""
    found = _DATE_TIME.match(value) if is_text(value) else None
    if found is not None:
        year, month, day, hour, minute, second = [int(found.group(index)) for index in range(1, 7)]
        offset_hour, offset_minute = found.group(7), found.group(8)
        if (
            _valid_date(year, month, day)
            and hour <= 23
            and minute <= 59
            and second <= 60
            and (offset_hour is None or (int(offset_hour) <= 23 and int(offset_minute) <= 59))
        ):
            return value  # type: ignore[no-any-return]
    raise _mismatch(path, "an RFC 3339 date-time", value)


def as_uuid(value, path):
    # type: (Any, str) -> str
    """A UUID in its 8-4-4-4-12 hex form, either case, kept as the string it came as."""
    if not is_text(value) or _UUID.match(value) is None:
        raise _mismatch(path, "a UUID", value)
    return value  # type: ignore[no-any-return]


def as_bytes(value, path):
    # type: (Any, str) -> bytes
    """Standard-alphabet base64 (RFC 4648 section 4); the = padding may be left out, nothing else is tolerated."""
    if is_text(value):
        body = value.rstrip("=")
        padding = len(value) - len(body)
        missing = (4 - len(body) % 4) % 4
        if _BASE64.match(body) is not None and len(body) % 4 != 1 and padding in (0, missing):
            return _base64.b64decode((body + "=" * missing).encode("ascii"))
    raise _mismatch(path, "base64 bytes", value)


def encode_bytes(value):
    # type: (Any) -> str
    """The base64 text of bytes, with padding."""
    return _base64.b64encode(value).decode("ascii")


def as_unknown(value, path):
    # type: (Any, str) -> Any
    """Any JSON value, null included, kept as received."""
    return value


def as_unknown_field(value, path):
    # type: (Any, str) -> Any
    """Any JSON value for a field: null is still an error unless the field is nullable (the field reader checks that first)."""
    if value is None:
        raise _mismatch(path, "a JSON value", value)
    return value
# @end

# @block       models.encode
# @summary     Serializes a value as compact UTF-8 JSON: models use to_json(), decimals become strings, UNSET fields are left out.
# @versions    >=2.7
# @source      [1] https://docs.python.org/3/library/json.html#json.dumps
# @quote       [1] "Serialize obj to a JSON formatted str using this conversion table."
# @retrieved   2026-12-05
# @tests       tests/test_models.py
# @requirement SDKL-JSON-004
def to_plain(value):
    # type: (Any) -> Any
    if hasattr(value, "to_json"):
        return to_plain(value.to_json())
    if isinstance(value, Decimal):
        return text_type(value)
    if isinstance(value, dict):
        return ordered_dict((to_text(key), to_plain(item)) for key, item in value.items() if item is not UNSET)
    if isinstance(value, (list, tuple)):
        return [to_plain(item) for item in value]
    return to_text(value)


def with_tag(data, key, tag):
    # type: (Mapping[str, Any], str, str) -> Dict[str, Any]
    """The JSON form of a union variant: its fields, then its tag."""
    tagged = ordered_dict(data)
    tagged[key] = tag
    return tagged


def encode_json(value):
    # type: (Any) -> bytes
    return text_type(_json.dumps(to_plain(value), separators=(",", ":"), ensure_ascii=False)).encode("utf-8")
# @end
