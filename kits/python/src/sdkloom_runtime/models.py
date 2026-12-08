# sdkloom Python kit: decoding and encoding JSON values.
from __future__ import absolute_import, division, unicode_literals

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
