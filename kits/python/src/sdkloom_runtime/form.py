# sdkloom Python kit: application/x-www-form-urlencoded request bodies.
from __future__ import absolute_import, division, unicode_literals

from .http import ArgumentError, form_text, scalar
from .models import to_plain

try:  # type names for annotations; Python 2.7 has no typing module
    from typing import Any, Tuple  # noqa: F401
except ImportError:  # pragma: no cover - Python 2.7
    pass

# @block       http.form
# @summary     Encodes a model as an application/x-www-form-urlencoded body: fields under their wire names sorted by name, each as name=value percent-encoded like a query string, a list repeating its name, absent and null fields left out.
# @versions    >=2.7
# @source      [1] https://url.spec.whatwg.org/#concept-urlencoded-serializer
# @quote       [1] "The application/x-www-form-urlencoded serializer, given tuples (a list of name-value tuples) and encoding (an encoding) with default UTF-8, runs these steps."
# @source      [2] https://docs.python.org/3/library/urllib.parse.html#urllib.parse.urlencode
# @quote       [2] "Convert a mapping object or a sequence of two-element tuples, which may contain str or bytes objects, to a percent-encoded ASCII text string."
# @retrieved   2026-12-08
# @tests       tests/test_form.py
# @requirement SDKL-HTTP-007
FORM_TYPE = "application/x-www-form-urlencoded"


def encode_form(value):
    # type: (Any) -> Tuple[bytes, str]
    """The form body for a model (or a dict of its JSON form) and its Content-Type."""
    plain = to_plain(value)
    if not isinstance(plain, dict):
        raise ArgumentError("a form body must be an object")
    pairs = []
    for name in sorted(plain):
        field = plain[name]
        if field is None:
            continue
        for item in field if isinstance(field, list) else [field]:
            if isinstance(item, (dict, list)):
                raise ArgumentError("form field " + name + " must be text, a number, a bool or a list of them")
            pairs.append(form_text(name) + "=" + form_text(scalar(item)))
    return "&".join(pairs).encode("ascii"), FORM_TYPE
# @end
