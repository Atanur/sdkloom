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
# @summary     Verifies a webhook's HMAC signature (SHA-1, SHA-256 or SHA-512) as the definition describes it (signed text from the body, headers and composite-header parameters; several signatures in one header, or a composite header like Stripe's t=...,v1=...; an optional timestamp tolerance against replays; one secret or a list of them for rotation), comparing in constant time, and raises WebhookSignatureError.
# @versions    >=2.7
# @source      [1] https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md
# @quote       [1] "When verifying symmetric signatures, use a constant time comparison function to compare the calculated with the expected signature."
# @quote       [1] "The signature header is a space delimited list of signatures associated with this webhook."
# @source      [2] https://docs.python.org/3/library/hmac.html#hmac.compare_digest
# @quote       [2] "This function uses an approach designed to prevent timing analysis by avoiding content-based short circuiting behaviour, making it appropriate for cryptography."
# @source      [3] https://docs.stripe.com/webhooks
# @quote       [3] "To mitigate such attacks, Stripe includes a timestamp in the Stripe-Signature header."
# @retrieved   2026-12-05
# @tests       tests/test_webhooks.py
# @requirement SDKL-HOOK-001

_PLACEHOLDER = re.compile(r"(\{[^{}]*\})")
_TIMESTAMP = re.compile(r"^[0-9]{1,15}$")
_ALGORITHMS = {"sha1": hashlib.sha1, "sha256": hashlib.sha256, "sha512": hashlib.sha512}
_TEXT = (type(""), type(b""))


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


def _check_timestamp(stamp, label, tolerance, now_seconds):
    # type: (str, str, int, int) -> None
    stamp = stamp.strip()
    if not _TIMESTAMP.match(stamp):
        raise WebhookSignatureError("missing or invalid " + label)
    if abs(now_seconds - int(stamp)) > tolerance:
        raise WebhookSignatureError("the webhook was signed at %s, more than %d s from now" % (stamp, tolerance))


def _parameters(given, separator):
    # type: (str, str) -> Any
    """The (key, value) parameters of a composite header, in order; items without "=" are ignored."""
    return [(item[:item.index("=")].strip(), item[item.index("=") + 1:].strip()) for item in given.split(separator) if "=" in item]


def _parameter(parameters, key):
    # type: (Any, str) -> Optional[str]
    for name, value in parameters:
        if name == key:
            return value
    return None


def verify_webhook(signature, body, headers, secret, now_seconds):
    # type: (Mapping[str, Any], Union[bytes, str], Any, Any, int) -> None
    """Raises WebhookSignatureError unless one of the header's signatures is the HMAC of the signed text for one of the
    secrets, made in time. `secret` is one string, or a list of the current and previous secrets while the sender rotates it."""
    secrets = [secret] if isinstance(secret, _TEXT) else list(secret)
    if not secrets:
        raise WebhookSignatureError("no secret was given to verify the webhook with")
    algorithm = signature.get("algorithm") or "sha256"
    if algorithm not in _ALGORITHMS:
        raise WebhookSignatureError("unsupported signature algorithm " + algorithm)
    raw = body if isinstance(body, bytes) else body.encode("utf-8")
    timestamp = signature.get("timestamp")
    if timestamp is not None and "header" in timestamp:
        _check_timestamp(_header(headers, timestamp["header"]) or "", timestamp["header"] + " header", timestamp["toleranceSeconds"], now_seconds)
    given = _header(headers, signature["header"])
    if given is None:
        raise WebhookSignatureError("missing " + signature["header"] + " header")
    composite = signature.get("composite")
    parts = _parameters(given, composite["separator"]) if composite is not None else []
    if timestamp is not None and "key" in timestamp:
        _check_timestamp(_parameter(parts, timestamp["key"]) or "", timestamp["key"] + " in the " + signature["header"] + " header", timestamp["toleranceSeconds"], now_seconds)
    message = b""
    for piece in _PLACEHOLDER.split(signature["signed"]):
        if piece == "{body}":
            message += raw
        elif piece.startswith("{@") and piece.endswith("}"):
            value = _parameter(parts, piece[2:-1])
            if value is None:
                raise WebhookSignatureError("missing " + piece[2:-1] + " in the " + signature["header"] + " header")
            message += value.encode("utf-8")
        elif piece.startswith("{") and piece.endswith("}"):
            value = _header(headers, piece[1:-1])
            if value is None:
                raise WebhookSignatureError("missing " + piece[1:-1] + " header")
            message += value.encode("utf-8")
        else:
            message += piece.encode("utf-8")
    sign_prefix = signature.get("prefix") or ""
    separator = signature.get("separator")
    if composite is not None:
        candidates = [value for name, value in parts if name == composite["signatureKey"]]
    else:
        pieces = given.split(separator) if separator else [given]
        candidates = [piece[len(sign_prefix):] for piece in pieces if piece.startswith(sign_prefix)]
    secret_prefix = signature.get("secretPrefix")
    matched = False
    unusable = 0
    for text in secrets:
        key_text = text[len(secret_prefix):] if secret_prefix and text.startswith(secret_prefix) else text
        try:
            key = base64.b64decode(key_text) if signature["secret"] == "base64" else key_text.encode("utf-8")  # type: ignore[union-attr]
        except (TypeError, ValueError):  # binascii.Error is a ValueError; Python 2.7 raises TypeError
            unusable += 1
            continue
        digest = hmac.new(key, message, _ALGORITHMS[algorithm]).digest()
        expected = digest.hex() if hasattr(digest, "hex") else digest.encode("hex")  # type: ignore[attr-defined]  # Python 2.7 has no bytes.hex
        if signature["encoding"] == "base64":
            expected = base64.b64encode(digest).decode("ascii")
        # Every candidate is compared with every secret: where the match is does not show in the time taken.
        for candidate in candidates:
            matched = hmac.compare_digest(candidate.encode("utf-8"), expected.encode("ascii")) or matched
    if matched:
        return
    if unusable == len(secrets):
        raise WebhookSignatureError("the secret is not valid base64")
    raise WebhookSignatureError("no signature matches: the webhook was not signed with this secret, or was changed after signing")
# @end
