# sdkloom Python kit: credential config fields (a secret the SDK user gives as text or as a function that returns it).
from __future__ import absolute_import, division, unicode_literals

from .compat import text_type

try:  # type names for type checkers; Python 2.7 has no typing module
    from typing import Any, Callable, Union  # noqa: F401
except ImportError:  # pragma: no cover
    pass

# @block       credentials.resolve
# @summary     Turns a credential option into text before a request: text is used as is, a callable is called every time and its result (text) is handed to the middleware; the async client also awaits an awaitable result. A provider that fails, or returns anything but text, fails the call with a CredentialError that names the middleware and the field and never the value.
# @versions    >=2.7
# @source      [1] https://docs.python.org/3/library/functions.html#callable
# @quote       [1] "Return True if the object argument appears callable, False if not."
# @source      [2] https://docs.python.org/3/library/inspect.html#inspect.isawaitable
# @quote       [2] "Return True if the object can be used in await expression."
# @retrieved   2026-12-11
# @tests       tests/test_credentials.py
# @requirement SDKL-PIPE-001


class CredentialError(Exception):
    """A credential provider failed or returned something other than text; the message names the middleware and the field, never the value."""

    def __init__(self, middleware, field, reason, cause=None):
        # type: (str, str, str, Any) -> None
        super(CredentialError, self).__init__("credential " + field + " of middleware " + middleware + ": " + reason)
        self.name = "CredentialError"
        self.middleware = middleware
        self.field = field
        self.__cause__ = cause


def is_awaitable(value):
    # type: (Any) -> bool
    return hasattr(value, "__await__")


def provider_failed(middleware, field, error):
    # type: (str, str, BaseException) -> CredentialError
    """The error for a provider that raised; only the type of the failure is named, as its message may hold the secret."""
    return CredentialError(middleware, field, "the provider failed (" + type(error).__name__ + ")", error)


def credential_text(middleware, field, value):
    # type: (str, str, Any) -> str
    """The text a provider returned, or a CredentialError when it is not text."""
    if is_awaitable(value):
        raise CredentialError(middleware, field, "the provider returned an awaitable; use the async client")
    if not isinstance(value, text_type) and not isinstance(value, str):
        raise CredentialError(middleware, field, "the provider returned " + type(value).__name__ + " instead of text")
    return value


def resolve_credential(middleware, field, source):
    # type: (str, str, Any) -> str
    """Text as is; a callable is called now."""
    if not callable(source):
        return source
    try:
        value = source()
    except Exception as error:  # noqa: BLE001 - reported as a CredentialError
        raise provider_failed(middleware, field, error)
    return credential_text(middleware, field, value)
# @end
