# sdkloom Python kit: iterating over every item of a paginated operation.

from __future__ import absolute_import, division, unicode_literals

import re

from .client import resolve_url
from .compat import urlsplit
from .http import ArgumentError

try:  # type names for annotations; Python 2.7 has no typing module
    from typing import Any, Callable, Iterator, Optional, Sequence  # noqa: F401
except ImportError:  # pragma: no cover - Python 2.7
    pass

# @block       pagination.iterate
# @summary     Walks the pages of a paginated operation lazily: fetches a page, yields its items, asks for the next call's parameters (None ends), so callers write one for loop.
# @versions    >=2.7
# @source      [1] https://docs.python.org/3/glossary.html#term-generator-function
# @quote       [1] "A function which returns a generator object. It looks like a normal function except that it contains yield expressions"
# @retrieved   2026-12-05
# @tests       tests/test_pagination.py
# @requirement SDKL-PAGE-001


def paginate(first, fetch, items, next_params):
    # type: (Any, Callable[[Any], Any], Callable[[Any], Sequence[Any]], Callable[[Any, Any, Sequence[Any]], Optional[Any]]) -> Iterator[Any]
    """Every item of every page, fetched one page at a time as the caller iterates."""
    params = first
    while params is not None:
        page = fetch(params)
        found = items(page)
        for item in found:
            yield item
        params = next_params(params, page, found)
# @end


# @block       pagination.link
# @summary     Finds the next page's URL in a Link header (RFC 8288): splits link-values at commas outside <...>, reads the rel parameter (quoted or not, several relation types allowed, compared case-insensitively) and returns the target of rel="next"; resolves it against the base URL, refusing an origin other than the base's unless allow-listed.
# @versions    >=2.7
# @source      [1] https://www.rfc-editor.org/rfc/rfc8288#section-3
# @quote       [1] "The Link header field provides a means for serialising one or more links into HTTP headers."
# @quote       [1] "The rel parameter can, however, contain multiple link relation types."
# @quote       [1] "MUST be compared character by character in a case-insensitive fashion."
# @source      [2] https://developer.mozilla.org/en-US/docs/Web/API/URL/origin
# @quote       [2] "For URLs using the ftp:, http:, https:, ws:, and wss: schemes, the protocol followed by //, followed by the host. Same as host, the port is only included if it's not the default for the protocol."
# @retrieved   2026-12-06
# @tests       tests/test_pagination.py
# @requirement SDKL-PAGE-001

_LINK_VALUE = re.compile(r"<([^>]*)>([^,]*)")


def next_link(header):
    # type: (Optional[str]) -> Optional[str]
    """The URL of the link with relation type "next" in a Link header, or None."""
    for target, params in _LINK_VALUE.findall(header or ""):
        for param in params.split(";"):
            name, _, value = param.partition("=")
            if name.strip().lower() != "rel" or not value:
                continue
            if "next" in value.strip().strip('"').lower().split():
                return target
            break
    return None


def http_origin(url):
    # type: (str) -> Optional[str]
    """A URL's origin (scheme://host[:port], default port omitted), or None when it is not an absolute http(s) URL."""
    parts = urlsplit(url)
    scheme = (parts.scheme or "").lower()
    if scheme not in ("http", "https") or not parts.hostname:
        return None
    host = parts.hostname.lower()
    if ":" in host:
        host = "[" + host + "]"
    try:
        port = parts.port
    except ValueError:
        return None
    if port is None or (scheme == "http" and port == 80) or (scheme == "https" and port == 443):
        return scheme + "://" + host
    return "%s://%s:%d" % (scheme, host, port)


def resolve_page_url(base, target, allowed_origins=()):
    # type: (str, str, Sequence[str]) -> str
    """The next page's URL, resolved against the base URL. A URL on another origin, or one that changes the scheme, is refused with an ArgumentError unless its origin is in allowed_origins."""
    if re.match(r"(?i)^[a-z][a-z0-9+.-]*:", target) and not re.match(r"(?i)^https?:", target):
        raise ArgumentError("pagination URL " + repr(target) + " is not an absolute http(s) URL")
    resolved = resolve_url(base, target)
    origin = http_origin(resolved)
    if origin is None:
        raise ArgumentError("pagination URL " + repr(target) + " is not an absolute http(s) URL")
    base_origin = http_origin(base)
    if base_origin is None:
        raise ArgumentError("base URL " + repr(base) + " is not an absolute http(s) URL")
    if origin != base_origin and origin not in [http_origin(entry) for entry in allowed_origins or ()]:
        raise ArgumentError("pagination URL " + resolved + " is on " + origin + "; add " + origin + " to allowed_pagination_origins to follow it")
    return resolved
# @end
