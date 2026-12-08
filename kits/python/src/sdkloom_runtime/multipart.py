# sdkloom Python kit: multipart/form-data request bodies.

from __future__ import absolute_import, division, unicode_literals

import uuid

from .compat import Record, to_text

try:  # type names for annotations; Python 2.7 has no typing module
    from typing import Optional, Tuple, Union  # noqa: F401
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
