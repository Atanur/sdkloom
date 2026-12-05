# sdkloom Python kit: decoding and encoding JSON values.
from __future__ import annotations

import json as _json
import re
from decimal import Decimal
from typing import Any, Callable, Dict, List, Mapping, Sequence, TypeVar

T = TypeVar("T")

# @block       models.decode
# @summary     Checks decoded JSON against the expected type; keeps object fields and enum values it does not know. Absent optional fields are UNSET, null is None.
# @versions    >=3.8
# @source      [1] https://www.rfc-editor.org/rfc/rfc8259#section-4
# @quote       [1] "An object structure is represented as a pair of curly brackets surrounding zero or more name/value pairs (or members)."
# @source      [2] https://docs.python.org/3/library/decimal.html
# @quote       [2] "The decimal module provides support for fast correctly rounded decimal floating-point arithmetic."
# @retrieved   2026-12-05
# @tests       tests/test_models.py
# @requirement SDKL-JSON-001
# @requirement SDKL-JSON-002
# @requirement SDKL-JSON-003
Decoder = Callable[[Any, str], T]


class _Unset:
    """Marks a field that was not sent. Falsy, so `if value:` treats it like None."""

    _instance = None

    def __new__(cls) -> "_Unset":
        if cls._instance is None:
            cls._instance = super().__new__(cls)
        return cls._instance

    def __bool__(self) -> bool:
        return False

    def __repr__(self) -> str:
        return "UNSET"

    def __copy__(self) -> "_Unset":
        return self

    def __deepcopy__(self, memo: Any) -> "_Unset":
        return self


UNSET: Any = _Unset()


class DecodeError(ValueError):
    def __init__(self, path: str, message: str) -> None:
        super().__init__(path + ": " + message)
        self.path = path


def _describe(value: Any) -> str:
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "boolean " + ("true" if value else "false")
    if isinstance(value, str):
        return "string " + _json.dumps(value, ensure_ascii=False)
    if isinstance(value, (int, float)):
        return "number " + repr(value)
    if isinstance(value, list):
        return "array"
    return "object"


def _mismatch(path: str, expected: str, value: Any) -> DecodeError:
    return DecodeError(path, "expected " + expected + ", got " + _describe(value))


_DECIMAL = re.compile(r"^-?\d+(\.\d+)?$")


def as_object(value: Any, path: str) -> Dict[str, Any]:
    if not isinstance(value, dict):
        raise _mismatch(path, "an object", value)
    return value


def as_string(value: Any, path: str) -> str:
    if not isinstance(value, str):
        raise _mismatch(path, "a string", value)
    return value


def _is_number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def as_number(value: Any, path: str) -> float:
    if not _is_number(value):
        raise _mismatch(path, "a number", value)
    return value


def as_integer(value: Any, path: str) -> int:
    if _is_number(value) and float(value).is_integer():
        return int(value)
    raise _mismatch(path, "an integer", value)


def as_boolean(value: Any, path: str) -> bool:
    if not isinstance(value, bool):
        raise _mismatch(path, "a boolean", value)
    return value


def as_decimal(value: Any, path: str) -> Decimal:
    """Decimals travel as strings to keep every digit; plain JSON numbers are accepted too."""
    if _is_number(value):
        return Decimal(repr(value))
    if isinstance(value, str) and _DECIMAL.match(value):
        return Decimal(value)
    raise _mismatch(path, "a decimal", value)


def as_enum(value: Any, path: str, known: Sequence[str]) -> str:
    """Any string is accepted so a value added by the server later does not break the SDK."""
    if not isinstance(value, str):
        raise _mismatch(path, "one of " + ", ".join(known), value)
    return value


def as_list(value: Any, path: str, item: Decoder[T]) -> List[T]:
    if not isinstance(value, list):
        raise _mismatch(path, "an array", value)
    return [item(entry, path + "[" + str(index) + "]") for index, entry in enumerate(value)]


def as_map(value: Any, path: str, item: Decoder[T]) -> Dict[str, T]:
    return {key: item(entry, path + "." + key) for key, entry in as_object(value, path).items()}


def field(obj: Mapping[str, Any], name: str, path: str, decode: Decoder[T], optional: bool, nullable: bool) -> Any:
    """Reads one field: absent is allowed only when optional (UNSET), null only when nullable (None)."""
    field_path = path + "." + name
    if name not in obj:
        if optional:
            return UNSET
        raise DecodeError(field_path, "is required")
    value = obj[name]
    if value is None and nullable:
        return None
    return decode(value, field_path)
# @end

# @block       models.encode
# @summary     Serializes a value as compact UTF-8 JSON: models use to_json(), decimals become strings, UNSET fields are left out.
# @versions    >=3.8
# @source      [1] https://docs.python.org/3/library/json.html#json.dumps
# @quote       [1] "Serialize obj to a JSON formatted str using this conversion table."
# @retrieved   2026-12-05
# @tests       tests/test_models.py
# @requirement SDKL-JSON-004
def to_plain(value: Any) -> Any:
    if hasattr(value, "to_json"):
        return to_plain(value.to_json())
    if isinstance(value, Decimal):
        return str(value)
    if isinstance(value, dict):
        return {key: to_plain(item) for key, item in value.items() if item is not UNSET}
    if isinstance(value, (list, tuple)):
        return [to_plain(item) for item in value]
    return value


def encode_json(value: Any) -> bytes:
    return _json.dumps(to_plain(value), separators=(",", ":"), ensure_ascii=False).encode("utf-8")
# @end
