# sdkloom Python kit: calling one operation.
from __future__ import absolute_import, division, unicode_literals

import re

from .compat import TYPE_CHECKING, Record, factory, replace
from .credentials import resolve_credential
from .context import UNKNOWN_SDK, Context, OperationInfo, State, SystemClock, create_emitter
from .errors import ApiError
from .form import encode_form
from .headers import read_headers
from .http import ArgumentError, HttpRequest, StreamBody, build_url, scalar
from .models import UNSET, DecodeError, encode_json
from .multipart import check_parts, encode_multipart
from .observe import observe_call
from .pipeline import run_pipeline
from .resilience import DEFAULT_MAX_REDIRECTS, RetryPolicy, follow_redirects, send_with_retries
from .sse import decode_events, parse_events
from .transport import SendOptions

try:  # type names for annotations in generated code and type checkers; Python 2.7 has no typing module
    from typing import Any, Callable, Iterable, Mapping, Optional, Sequence, Tuple  # noqa: F401

    from .context import EventListener, SdkInfo  # noqa: F401
    from .errors import ErrorFactory  # noqa: F401
    from .http import HttpResponse  # noqa: F401
    from .models import Decoder  # noqa: F401
    from .pipeline import Handler, Next  # noqa: F401
    from .transport import Transport  # noqa: F401
except ImportError:  # pragma: no cover
    pass

# @block       client.call
# @summary     Sends one operation: refuses one newer than the pinned API version, builds URL, headers (with the API version) and body, runs the middleware chain, sends it (following redirects and retrying as the client's or the call's policy says, each attempt reported to the observer) and turns the response into a result or an error. A stream body is passed to the transport as a StreamBody, read as it is sent; a stream result is the response's chunks as they arrive. Neither is collected in memory.
# @versions    >=2.7
# @source      [1] https://www.rfc-editor.org/rfc/rfc9110#section-15.5
# @quote       [1] "The 4xx (Client Error) class of status code indicates that the client seems to have erred."
# @source      [2] https://www.rfc-editor.org/rfc/rfc9110#section-15.6
# @quote       [2] "The 5xx (Server Error) class of status code indicates that the server is aware that it has erred or is incapable of performing the requested method."
# @retrieved   2026-12-05
# @tests       tests/test_client.py
# @requirement SDKL-ERR-001
# @requirement SDKL-PIPE-001
# @requirement SDKL-OBS-001
# @requirement SDKL-CALL-001
# @requirement SDKL-HTTP-014
# @requirement SDKL-HTTP-016
# @requirement SDKL-RETRY-001
if TYPE_CHECKING:
    Middleware = Callable[[HttpRequest, Next, Context], HttpResponse]
else:
    try:
        Middleware = Callable[[HttpRequest, Next, Context], HttpResponse]
    except NameError:  # pragma: no cover - Python 2.7
        Middleware = object
_JSON = "application/json"
_BYTES = "application/octet-stream"
_EVENTS = "text/event-stream"
_NO_CONTENT = (204, 205)


class MiddlewareEntry(Record):
    """name and run(request, call_next, ctx) of one middleware with its configuration bound; config is that
    configuration and credentials the names of its fields that may be a function returning the text."""

    _fields = ("name", "run", "config", "credentials")
    _defaults = {"config": None, "credentials": ()}
    _secret = ("config",)


def entry(name, middleware, config, credentials=()):
    # type: (str, Middleware, Any, Sequence[str]) -> MiddlewareEntry
    """Binds a middleware to its configuration. The fields named in credentials may be text or a function that returns
    the text; the function is called before every request the middleware handles."""
    # A call hands over the configuration with its credentials resolved as ctx.config; without one the bound one is used.
    return MiddlewareEntry(
        name,
        lambda request, call_next, base: middleware(request, call_next, base.with_config(config if base.config is None else base.config)),
        config,
        tuple(credentials),
    )


class ParamSpec(Record):
    _fields = ("name", "location")


class OperationSpec(Record):
    """What generated code knows about one operation: name, method, path, params, body kind ("json", "form", "bytes", "stream", "multipart") and result kind ("text" and "events" too, the latter with decode_event for its data), decoder, error factories and middleware (skip: names of the SDK-wide middleware this operation does not run).

    content_type and accept replace the default Content-Type and Accept; optional lets a 204 or an empty body give None; parts
    are the PartSpecs of a typed multipart body; headers the HeaderSpecs of the response headers handed over with the result.
    """

    _fields = ("name", "method", "path", "params", "body", "result", "decode", "errors", "use", "decode_event", "since", "content_type", "accept", "optional", "parts", "headers", "skip")
    _defaults = {
        "params": (),
        "body": None,
        "result": None,
        "decode": None,
        "errors": factory(dict),
        "use": (),
        "decode_event": None,
        "since": None,
        "content_type": None,
        "accept": None,
        "optional": False,
        "parts": None,
        "headers": None,
        "skip": (),
    }


class ClientRuntime(Record):
    """Everything a client shares between calls."""

    _fields = ("base_url", "transport", "clock", "state", "middleware", "registry", "user_middleware", "listeners", "timeout_ms", "allowed_pagination_origins", "sdk", "api_version", "tracer", "retry", "max_redirects")
    _defaults = {
        "clock": factory(SystemClock),
        "state": None,
        "middleware": (),
        "registry": factory(dict),
        "user_middleware": (),
        "listeners": (),
        "timeout_ms": None,
        "allowed_pagination_origins": (),
        "sdk": UNKNOWN_SDK,
        "api_version": None,
        "tracer": None,
        "retry": None,
        "max_redirects": DEFAULT_MAX_REDIRECTS,
    }


class ApiVersion(Record):
    """The API version a client is pinned to (value), the header that carries it and every version, oldest first."""

    _fields = ("header", "value", "values")


def check_api_version(version, operation, since):
    # type: (Optional[ApiVersion], str, Optional[str]) -> None
    """Refuses an operation newer than the pinned API version, or a version the SDK does not know."""
    if version is None:
        return
    if version.value not in version.values:
        raise ArgumentError("unknown API version " + version.value + "; this SDK knows " + ", ".join(version.values))
    if since is not None and list(version.values).index(since) > list(version.values).index(version.value):
        raise ArgumentError(operation + " needs API version " + since + " or later; this client uses " + version.value)


class CallOptions(Record):
    """Per-call settings: timeout_ms, extra headers, base_url, url to call instead of the one built from the path and
    query (the next page a Link header named; resolved against the base URL like resolve_url), retry (a RetryPolicy that
    replaces the client's for this call) and idempotency_key (sent in the policy's idempotency header on every attempt)."""

    _fields = ("timeout_ms", "headers", "base_url", "url", "retry", "idempotency_key")
    _defaults = {"timeout_ms": None, "headers": None, "base_url": None, "url": None, "retry": None, "idempotency_key": None}
    _header_fields = ("headers",)


def resolve_url(base, url):
    # type: (str, str) -> str
    """A URL from the API resolved against the base URL: absolute as is, "//host/path" on the base's scheme, "/path" on its origin, else after it."""
    if re.match(r"(?i)^https?://", url):
        return url
    if url.startswith("//"):
        return re.sub(r"(?i)^(https?):.*$", r"\1:", base) + url
    if url.startswith("/"):
        return re.sub(r"(?i)^(https?://[^/]+).*$", r"\1", base) + url
    return base.rstrip("/") + "/" + url


class RawResult(Record):
    """data, the HttpResponse it came from and headers, the response headers the operation declares (a dict by name in code)."""

    _fields = ("data", "response", "headers")
    _defaults = {"headers": factory(dict)}
    _hidden = ("headers",)


def _present(value):
    # type: (Any) -> bool
    return value is not None and value is not UNSET


def _encode_body(spec, value):
    # type: (OperationSpec, Any) -> Optional[Tuple[Any, str]]
    kind = spec.body
    if kind is None or not _present(value):
        return None
    if kind == "json":
        return encode_json(value), spec.content_type or _JSON
    if kind == "form":
        return encode_form(value)
    if kind == "multipart":
        return encode_multipart(value if spec.parts is None else check_parts(value, spec.parts))
    if isinstance(value, (bytes, bytearray)):
        return bytes(value), spec.content_type or _BYTES
    if kind == "stream":
        # Sent as it is read, never collected: an iterable of bytes (a generator, a binary file) becomes a StreamBody.
        return (value if isinstance(value, StreamBody) else StreamBody(value)), spec.content_type or _BYTES
    return b"".join(bytes(chunk) for chunk in value), spec.content_type or _BYTES


def _accept(spec):
    # type: (OperationSpec) -> str
    if spec.accept is not None:
        return spec.accept
    if spec.result == "events":
        return _EVENTS
    return "*/*" if spec.result in ("bytes", "stream") else _JSON


def _build_request(runtime, spec, args, options):
    # type: (ClientRuntime, OperationSpec, Mapping[str, Any], CallOptions) -> HttpRequest
    def params(location):
        # type: (str) -> Sequence[ParamSpec]
        return [param for param in spec.params if param.location == location]

    path_params = {param.name: args[param.name] for param in params("path") if param.name in args}
    query = [(param.name, args.get(param.name) if _present(args.get(param.name)) else None) for param in params("query")]
    header_params = [(param.name, scalar(args[param.name])) for param in params("header") if _present(args.get(param.name))]
    body = _encode_body(spec, args.get("body"))
    accept = _accept(spec)
    version = [(runtime.api_version.header, runtime.api_version.value)] if runtime.api_version is not None else []
    headers = [("accept", accept)] + ([("content-type", body[1])] if body else []) + version + header_params + list((options.headers or {}).items())

    base = options.base_url or runtime.base_url
    url = build_url(base, spec.path, path_params, query) if options.url is None else resolve_url(base, options.url)
    request = HttpRequest(spec.method, url, (), body[0] if body else None)
    for name, value in headers:
        request = request.with_header(name, value)
    return request


def _read_no_body(spec, response):
    # type: (OperationSpec, HttpResponse) -> Any
    """A JSON result whose response has no body: a nullable result (its decoder accepts None) reads as None, any other is a DecodeError that names the missing body."""
    if spec.decode is not None:
        try:
            return spec.decode(None, "$")
        except DecodeError:
            pass
    raise DecodeError("$", "expected a JSON body, got none (status " + str(response.status) + ")")


def _read_result(spec, response):
    # type: (OperationSpec, HttpResponse) -> Any
    if spec.result is None:
        return None
    if spec.result == "events":
        return decode_events(parse_events(response.chunks()), spec.decode_event)
    if spec.result == "stream":
        # The chunks as they arrive; the body is never read whole (a streamed response's body is empty until read).
        return None if spec.optional and response.status in _NO_CONTENT else response.chunks()
    # No content follows a 204 or 205, and a HEAD answer has none: nothing reaches a JSON parser.
    empty = response.status in _NO_CONTENT or len(response.body) == 0
    if empty and spec.optional:
        return None
    if spec.result == "json":
        if empty:
            return _read_no_body(spec, response)
        value = response.json()
        return value if spec.decode is None else spec.decode(value, "$")
    if spec.result == "text":
        return "" if empty else response.text()
    if spec.result == "bytes":
        return response.body
    return None


def _error_for(spec, response):
    # type: (OperationSpec, HttpResponse) -> ApiError
    try:
        body = response.json()
    except ValueError:
        body = response.text()
    factory = spec.errors.get(response.status)
    return factory(response.status, body, response) if factory else ApiError(response.status, body, response)


def _lookup(registry, name):
    # type: (Mapping[str, MiddlewareEntry], str) -> MiddlewareEntry
    if name not in registry:
        raise KeyError("unknown middleware " + name)
    return registry[name]


def chain_entries(runtime, spec):
    # type: (ClientRuntime, OperationSpec) -> list
    """The middleware one operation runs, in order: the SDK-wide ones except those it skips, its own, then the user's."""
    wide = [item for item in runtime.middleware if item.name not in spec.skip]
    return wide + [_lookup(runtime.registry, name) for name in spec.use] + list(runtime.user_middleware)


def _credential_config(item, resolved):
    # type: (MiddlewareEntry, Optional[Mapping[Tuple[str, str], Any]]) -> Optional[Mapping[str, Any]]
    """The configuration of a middleware with its credentials as text, or None when it has none; a failure that was
    recorded while resolving ahead (the async client) is raised here, inside the call."""
    if not item.credentials:
        return None
    config = dict(item.config)
    for field in item.credentials:
        known = (resolved or {}).get((item.name, field))
        if isinstance(known, Exception):
            raise known
        config[field] = known if known is not None else resolve_credential(item.name, field, config.get(field))
    return config


def call_operation(runtime, spec, args, options=None, resolved=None, cancel=None):
    # type: (ClientRuntime, OperationSpec, Mapping[str, Any], Optional[CallOptions], Optional[Mapping[Tuple[str, str], Any]], Optional[Any]) -> RawResult
    """Sends the operation. cancel is an optional threading.Event: once set, the call stops waiting between attempts and fails as cancelled."""
    options = options or CallOptions()
    check_api_version(runtime.api_version, spec.name, spec.since)
    request = _build_request(runtime, spec, args, options)
    send_options = SendOptions(timeout_ms=options.timeout_ms if options.timeout_ms is not None else runtime.timeout_ms, stream=spec.result in ("events", "stream"))

    def send_once(current):
        # type: (HttpRequest) -> HttpResponse
        return runtime.transport(current, send_options)

    def send(current):
        # type: (HttpRequest) -> HttpResponse
        return follow_redirects(send_once, current, runtime.max_redirects, cancel)

    policy = options.retry if options.retry is not None else (runtime.retry or RetryPolicy())

    emit = create_emitter(runtime.listeners)
    observer = observe_call(emit, runtime.clock, runtime.tracer, OperationInfo(spec.name, spec.method, spec.path), request)
    base = Context(
        config=None,
        operation=OperationInfo(spec.name, spec.method, spec.path),
        clock=runtime.clock,
        state=runtime.state or State(runtime.clock),
        emit=emit,
        send=send,
        sdk=runtime.sdk,
        timeout_ms=options.timeout_ms,
    )
    entries = chain_entries(runtime, spec)

    attempt = observer.wrap(send)

    def last(current):
        # type: (HttpRequest) -> HttpResponse
        return send_with_retries(attempt, current, policy, runtime.clock, options.idempotency_key, cancel)

    try:
        handlers = [_bind(item, replace(base, config=_credential_config(item, resolved))) for item in entries]
        response = run_pipeline(handlers, observer.request, last)
    except Exception as error:
        observer.fail(error)
        raise
    if not 200 <= response.status <= 299:
        failure = _error_for(spec, response)
        observer.fail(failure)
        raise failure
    observer.ok(response)
    return RawResult(_read_result(spec, response), response, read_headers(response, spec.headers) if spec.headers else {})


def _bind(item, base):
    # type: (MiddlewareEntry, Context) -> Handler
    return lambda request, call_next: item.run(request, call_next, base)
# @end
