# sdkloom Python kit: multipart/form-data request bodies.

from __future__ import absolute_import, division, unicode_literals

import uuid

from .compat import Record, to_text
from .http import ArgumentError

try:  # type names for annotations; Python 2.7 has no typing module
    from typing import Optional, Sequence, Tuple, Union  # noqa: F401
except ImportError:  # pragma: no cover - Python 2.7
    pass

# @block       http.multipart
# @summary     A multipart/form-data body (RFC 7578) built from text fields and files, immutable; encoded with a random boundary, one part per field with a Content-Disposition naming it (and the file name for files), quotes and line breaks in names percent-encoded.
# @versions    >=2.7
# @source      [1] https://www.rfc-editor.org/rfc/rfc7578#section-4.2
# @quote       [1] "Each part MUST contain a Content-Disposition header field"
# @source      [2] https://www.rfc-editor.org/rfc/rfc7578#section-4.1
# @quote       [2] "As with other multipart types, the parts are delimited with a boundary delimiter"
# @retrieved   2026-12-06
# @tests       tests/test_multipart.py
# @requirement SDKL-HTTP-005
# @requirement SDKL-HTTP-013


class MultipartPart(Record):
    """name, value (text for a field, bytes for a file), filename and content_type (files only)."""

    _fields = ("name", "value", "filename", "content_type")
    _defaults = {"filename": None, "content_type": None}


class MultipartForm(Record):
    """Text fields and files, in order: MultipartForm().field("title", "Q4").file("report", "q4.pdf", "application/pdf", data)."""

    _fields = ("parts",)
    _defaults = {"parts": ()}

    def field(self, name, value):
        # type: (str, str) -> MultipartForm
        """A copy with a text field added."""
        return MultipartForm(tuple(self.parts) + (MultipartPart(name, value),))

    def file(self, name, filename, content_type, data):
        # type: (str, str, str, bytes) -> MultipartForm
        """A copy with a file added."""
        return MultipartForm(tuple(self.parts) + (MultipartPart(name, bytes(data), filename, content_type),))


class PartSpec(Record):
    """One named part of a typed multipart body: name, file (a file rather than a text field), optional and the content_type a file takes when the form gives none."""

    _fields = ("name", "file", "optional", "content_type")
    _defaults = {"optional": False, "content_type": None}


def check_parts(form, specs):
    # type: (MultipartForm, Sequence[PartSpec]) -> MultipartForm
    """Checks a form against the parts its operation names; returns it with the declared content type on files that have none.

    Every part must be named, a required one present, a text field without a file name and a file with one; each problem
    is an ArgumentError.
    """
    known = dict((spec.name, spec) for spec in specs)
    for part in form.parts:
        spec = known.get(part.name)
        if spec is None:
            raise ArgumentError("multipart part " + part.name + " is not one of " + ", ".join(entry.name for entry in specs))
        if spec.file and part.filename is None:
            raise ArgumentError("multipart part " + part.name + " must be a file")
        if not spec.file and part.filename is not None:
            raise ArgumentError("multipart part " + part.name + " is a text field, not a file")
    present = set(part.name for part in form.parts)
    for spec in specs:
        if not spec.optional and spec.name not in present:
            raise ArgumentError("multipart part " + spec.name + " is required")
    return MultipartForm(
        tuple(
            MultipartPart(part.name, part.value, part.filename, known[part.name].content_type)
            if part.filename is not None and part.content_type is None and known[part.name].content_type is not None
            else part
            for part in form.parts
        )
    )


def _quoted(text):
    # type: (str) -> str
    return '"' + to_text(text).replace('"', "%22").replace("\r", "%0D").replace("\n", "%0A") + '"'


def encode_multipart(form, boundary=None):
    # type: (MultipartForm, Optional[str]) -> Tuple[bytes, str]
    """The body bytes and the Content-Type header with its boundary."""
    boundary = boundary or "sdkloom-" + str(uuid.uuid4())
    chunks = []
    for part in form.parts:
        head = "--" + boundary + "\r\nContent-Disposition: form-data; name=" + _quoted(part.name)
        if part.filename is not None:
            head += "; filename=" + _quoted(part.filename) + "\r\nContent-Type: " + (part.content_type or "application/octet-stream")
        chunks.append((head + "\r\n\r\n").encode("utf-8"))
        chunks.append(bytes(part.value) if isinstance(part.value, (bytes, bytearray)) and part.filename is not None else to_text(part.value).encode("utf-8"))
        chunks.append(b"\r\n")
    chunks.append(("--" + boundary + "--\r\n").encode("utf-8"))
    return b"".join(bytes(chunk) for chunk in chunks), "multipart/form-data; boundary=" + boundary
# @end
