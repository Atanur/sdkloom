# sdkloom Python kit: verifying the signature of a webhook the API sent.

from __future__ import absolute_import, division, unicode_literals

import base64
import hashlib
import hmac
import re

try:  # type names for annotations; Python 2.7 has no typing module
    from typing import Any, Mapping, Optional, Union  # noqa: F401
except ImportError:  # pragma: no cover - Python 2.7
    pass

# @block       webhooks.verify
# @summary     Verifies a webhook's HMAC-SHA256 signature as the definition describes it (signed text from the body and headers, several signatures in one header, an optional timestamp tolerance against replays), comparing in constant time, and raises WebhookSignatureError.
# @versions    >=2.7
# @source      [1] https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md
# @quote       [1] "When verifying symmetric signatures, use a constant time comparison function to compare the calculated with the expected signature."
# @quote       [1] "The signature header is a space delimited list of signatures associated with this webhook."
# @source      [2] https://docs.python.org/3/library/hmac.html#hmac.compare_digest
# @quote       [2] "This function uses an approach designed to prevent timing analysis by avoiding content-based short circuiting behaviour, making it appropriate for cryptography."
# @retrieved   2026-12-05
# @tests       tests/test_webhooks.py
# @requirement SDKL-HOOK-001

_PLACEHOLDER = re.compile(r"(\{[^{}]*\})")
_TIMESTAMP = re.compile(r"^[0-9]{1,15}$")


class WebhookSignatureError(ValueError):
    """The webhook was not signed with the secret, or is too old or too new."""

    name = "WebhookSignatureError"


def _header(headers, name):
    # type: (Any, str) -> Optional[str]
    """A header by name, case-insensitively, from a dict or anything with items() (http.server, WSGI adapters)."""
    for key, value in headers.items():
        if key.lower() == name:
            return value
    return None


def verify_webhook(signature, body, headers, secret, now_seconds):
    # type: (Mapping[str, Any], Union[bytes, str], Any, str, int) -> None
    """Raises WebhookSignatureError unless one of the header's signatures is the HMAC of the signed text, made in time."""
    raw = body if isinstance(body, bytes) else body.encode("utf-8")
    timestamp = signature.get("timestamp")
    if timestamp is not None:
        stamp = (_header(headers, timestamp["header"]) or "").strip()
        if not _TIMESTAMP.match(stamp):
            raise WebhookSignatureError("missing or invalid " + timestamp["header"] + " header")
        if abs(now_seconds - int(stamp)) > timestamp["toleranceSeconds"]:
            raise WebhookSignatureError("the webhook was signed at %s, more than %d s from now" % (stamp, timestamp["toleranceSeconds"]))
    given = _header(headers, signature["header"])
    if given is None:
        raise WebhookSignatureError("missing " + signature["header"] + " header")
    message = b""
    for piece in _PLACEHOLDER.split(signature["signed"]):
        if piece == "{body}":
            message += raw
        elif piece.startswith("{") and piece.endswith("}"):
            value = _header(headers, piece[1:-1])
            if value is None:
                raise WebhookSignatureError("missing " + piece[1:-1] + " header")
            message += value.encode("utf-8")
        else:
            message += piece.encode("utf-8")
    prefix = signature.get("secretPrefix")
    key_text = secret[len(prefix):] if prefix and secret.startswith(prefix) else secret
    key = base64.b64decode(key_text) if signature["secret"] == "base64" else key_text.encode("utf-8")
    digest = hmac.new(key, message, hashlib.sha256).digest()
    expected = digest.hex() if hasattr(digest, "hex") else digest.encode("hex")  # Python 2.7 has no bytes.hex
    if signature["encoding"] == "base64":
        expected = base64.b64encode(digest).decode("ascii")
    sign_prefix = signature.get("prefix") or ""
    separator = signature.get("separator")
    candidates = given.split(separator) if separator else [given]
    found = [hmac.compare_digest(candidate[len(sign_prefix):].encode("utf-8"), expected.encode("ascii")) for candidate in candidates if candidate.startswith(sign_prefix)]
    if True not in found:
        raise WebhookSignatureError("no signature matches: the webhook was not signed with this secret, or was changed after signing")
# @end
