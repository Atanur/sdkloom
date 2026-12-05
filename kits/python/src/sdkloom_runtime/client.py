# sdkloom Python kit: calling one operation.
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Callable, Iterable, Mapping, Optional, Sequence, Tuple

from .context import UNKNOWN_SDK, Context, EventListener, OperationInfo, SdkInfo, State, SystemClock, create_emitter
from .errors import ApiError, ErrorFactory
from .http import HttpRequest, HttpResponse, build_url, scalar
from .models import UNSET, Decoder, encode_json
from .pipeline import Handler, Next, run_pipeline
from .transport import SendOptions, Transport

# @block       client.call
# @summary     Sends one operation: builds URL, headers and body, runs the middleware chain, sends it and turns the response into a result or an error.
# @versions    >=3.8
# @source      [1] https://www.rfc-editor.org/rfc/rfc9110#section-15.5
# @quote       [1] "The 4xx (Client Error) class of status code indicates that the client seems to have erred."
# @source      [2] https://www.rfc-editor.org/rfc/rfc9110#section-15.6
# @quote       [2] "The 5xx (Server Error) class of status code indicates that the server is aware that it has erred or is incapable of performing the requested method."
# @retrieved   2026-12-05
# @tests       tests/test_client.py
# @requirement SDKL-ERR-001
# @requirement SDKL-PIPE-001
Middleware = Callable[[HttpRequest, Next, Context], HttpResponse]
_JSON = "application/json"
_BYTES = "application/octet-stream"


@dataclass(frozen=True)
class MiddlewareEntry:
    name: str
    run: Callable[[HttpRequest, Next, Context], HttpResponse]


def entry(name: str, middleware: Middleware, config: Any) -> MiddlewareEntry:
    """Binds a middleware to its configuration."""
    return MiddlewareEntry(name, lambda request, call_next, base: middleware(request, call_next, base.with_config(config)))


@dataclass(frozen=True)
class ParamSpec:
    name: str
    location: str


@dataclass(frozen=True)
class OperationSpec:
    name: str
    method: str
    path: str
    params: Tuple[ParamSpec, ...] = ()
    body: Optional[str] = None
    result: Optional[str] = None
    decode: Optional[Decoder[Any]] = None
    errors: Mapping[int, ErrorFactory] = field(default_factory=dict)
    use: Tuple[str, ...] = ()


@dataclass(frozen=True)
class ClientRuntime:
    base_url: str
    transport: Transport
    clock: Any = field(default_factory=SystemClock)
    state: Optional[State] = None
    middleware: Tuple[MiddlewareEntry, ...] = ()
    registry: Mapping[str, MiddlewareEntry] = field(default_factory=dict)
    user_middleware: Tuple[MiddlewareEntry, ...] = ()
    listeners: Tuple[EventListener, ...] = ()
    timeout_ms: Optional[int] = None
    sdk: SdkInfo = UNKNOWN_SDK


@dataclass(frozen=True)
class CallOptions:
    timeout_ms: Optional[int] = None
    headers: Optional[Mapping[str, str]] = None
    base_url: Optional[str] = None


@dataclass(frozen=True)
class RawResult:
    data: Any
    response: HttpResponse


def _present(value: Any) -> bool:
    return value is not None and value is not UNSET


def _encode_body(kind: Optional[str], value: Any) -> Optional[Tuple[bytes, str]]:
    if kind is None or not _present(value):
        return None
    if kind == "json":
        return encode_json(value), _JSON
    if isinstance(value, (bytes, bytearray)):
        return bytes(value), _BYTES
    return b"".join(value), _BYTES


def _build_request(runtime: ClientRuntime, spec: OperationSpec, args: Mapping[str, Any], options: CallOptions) -> HttpRequest:
    def params(location: str) -> Sequence[ParamSpec]:
        return [param for param in spec.params if param.location == location]

    path_params = {param.name: args[param.name] for param in params("path") if param.name in args}
    query = [(param.name, args.get(param.name) if _present(args.get(param.name)) else None) for param in params("query")]
    header_params = [(param.name, scalar(args[param.name])) for param in params("header") if _present(args.get(param.name))]
    body = _encode_body(spec.body, args.get("body"))
    accept = "*/*" if spec.result in ("bytes", "stream") else _JSON
    headers = [("accept", accept)] + ([("content-type", body[1])] if body else []) + header_params + list((options.headers or {}).items())

    request = HttpRequest(spec.method, build_url(options.base_url or runtime.base_url, spec.path, path_params, query), (), body[0] if body else None)
    for name, value in headers:
        request = request.with_header(name, value)
    return request


def _read_result(spec: OperationSpec, response: HttpResponse) -> Any:
    if spec.result == "json":
        value = response.json()
        return value if spec.decode is None else spec.decode(value, "$")
    if spec.result == "bytes":
        return response.body
    if spec.result == "stream":
        return iter([response.body])
    return None


def _error_for(spec: OperationSpec, response: HttpResponse) -> ApiError:
    try:
        body = response.json()
    except ValueError:
        body = response.text()
    factory = spec.errors.get(response.status)
    return factory(response.status, body, response) if factory else ApiError(response.status, body, response)


def _lookup(registry: Mapping[str, MiddlewareEntry], name: str) -> MiddlewareEntry:
    if name not in registry:
        raise KeyError("unknown middleware " + name)
    return registry[name]


def call_operation(runtime: ClientRuntime, spec: OperationSpec, args: Mapping[str, Any], options: Optional[CallOptions] = None) -> RawResult:
    options = options or CallOptions()
    request = _build_request(runtime, spec, args, options)
    send_options = SendOptions(timeout_ms=options.timeout_ms if options.timeout_ms is not None else runtime.timeout_ms)

    def send(current: HttpRequest) -> HttpResponse:
        return runtime.transport(current, send_options)

    base = Context(
        config=None,
        operation=OperationInfo(spec.name, spec.method, spec.path),
        clock=runtime.clock,
        state=runtime.state or State(runtime.clock),
        emit=create_emitter(runtime.listeners),
        send=send,
        sdk=runtime.sdk,
    )
    entries: Iterable[MiddlewareEntry] = list(runtime.middleware) + [_lookup(runtime.registry, name) for name in spec.use] + list(runtime.user_middleware)
    handlers = [_bind(item, base) for item in entries]

    response = run_pipeline(handlers, request, send)
    if not 200 <= response.status <= 299:
        raise _error_for(spec, response)
    return RawResult(_read_result(spec, response), response)


def _bind(item: MiddlewareEntry, base: Context) -> Handler:
    return lambda request, call_next: item.run(request, call_next, base)
# @end
