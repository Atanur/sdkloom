// sdkloom TypeScript kit: calling one operation.

import { createEmitter, type Clock, type Context, type ContextBase, type EventListener, type SdkInfo, type State } from "./context.ts";
import { ApiError, type ErrorFactory } from "./errors.ts";
import { ArgumentError, buildUrl, collectBytes, HttpRequest, INSPECT, REDACTED, type HttpResponse, type QueryScalar, type QueryValue, type RequestBody } from "./http.ts";
import { encodeJson, type Decoder } from "./models.ts";
import { encodeMultipart, type MultipartForm } from "./multipart.ts";
import { runPipeline, type Handler, type Next } from "./pipeline.ts";
import { observeCall, type Tracer } from "./observe.ts";
import { decodeEvents, parseEvents } from "./sse.ts";
import type { SendOptions, Transport } from "./transport.ts";

// @block       client.call
// @summary     Sends one operation: refuses one newer than the pinned API version, builds URL, headers (with the API version) and body, runs the middleware chain, sends it and turns the response into a result or an error.
// @versions    >=18
// @source      [1] https://www.rfc-editor.org/rfc/rfc9110#section-15.5
// @quote       [1] "The 4xx (Client Error) class of status code indicates that the client seems to have erred."
// @source      [2] https://www.rfc-editor.org/rfc/rfc9110#section-15.6
// @quote       [2] "The 5xx (Server Error) class of status code indicates that the server is aware that it has erred or is incapable of performing the requested method."
// @retrieved   2026-12-05
// @tests       tests/client.test.ts
// @requirement SDKL-ERR-001
// @requirement SDKL-PIPE-001
// @requirement SDKL-OBS-001
export type Middleware<C> = (request: HttpRequest, next: Next, ctx: Context<C>) => Promise<HttpResponse>;

export interface MiddlewareEntry {
  readonly name: string;
  readonly run: (request: HttpRequest, next: Next, base: ContextBase) => Promise<HttpResponse>;
}

/** Binds a middleware to its configuration. */
export function entry<C>(name: string, middleware: Middleware<C>, config: C): MiddlewareEntry {
  // The middleware reads ctx.config as is; console.log and JSON.stringify of it show "[REDACTED]": it holds secrets.
  const hidden = typeof config === "object" && config !== null ? hideConfig(config) : config;
  return { name, run: (request, next, base) => middleware(request, next, { ...base, config: hidden }) };
}

function hideConfig<C extends object>(config: C): C {
  const copy = { ...config };
  Object.defineProperty(copy, INSPECT, { enumerable: false, value: () => REDACTED });
  Object.defineProperty(copy, "toJSON", { enumerable: false, value: () => REDACTED });
  return copy;
}

export type BodyKind = "json" | "bytes" | "stream" | "multipart";

/** What a successful response holds: a body kind, or a stream of server-sent events. */
export type ResultKind = BodyKind | "events";

export interface ParamSpec {
  /** The name of the argument, in code. */
  readonly name: string;
  /** The name sent in the path template, query string or header, when it is not `name`. */
  readonly wire?: string;
  readonly in: "path" | "query" | "header";
}

export interface OperationSpec<R> {
  readonly name: string;
  readonly method: string;
  readonly path: string;
  readonly params: readonly ParamSpec[];
  readonly body?: BodyKind;
  readonly result?: ResultKind;
  readonly decode?: Decoder<R>;
  /** Turns the body from the SDK's model into the JSON it is sent as (fields sent under other names); without it the body is sent as it is. */
  readonly encode?: (value: never) => unknown;
  /** For an events result: reads each event's JSON data; without it the data stays text. */
  readonly decodeEvent?: Decoder<unknown>;
  readonly errors: Readonly<Record<number, ErrorFactory>>;
  /** Operation-level middleware names, looked up in the client's registry. */
  readonly use: readonly string[];
  /** The first API version that has the operation. */
  readonly since?: string;
}

export interface ClientRuntime {
  readonly baseUrl: string;
  readonly transport: Transport;
  readonly middleware: readonly MiddlewareEntry[];
  readonly registry: Readonly<Record<string, MiddlewareEntry>>;
  readonly userMiddleware: readonly MiddlewareEntry[];
  readonly clock: Clock;
  readonly state: State;
  readonly listeners: readonly EventListener[];
  /** Starts a span per call and propagates its traceparent; see Tracer. */
  readonly tracer?: Tracer;
  readonly timeoutMs?: number;
  /** Origins (scheme://host[:port]) a Link pagination URL may leave the base URL for; same-origin is always allowed. */
  readonly allowedPaginationOrigins?: readonly string[];
  /** Shown to middleware as ctx.sdk; empty name and version when not given. */
  readonly sdk?: SdkInfo;
  /** The API version this client is pinned to, the header that carries it and every version, oldest first. */
  readonly apiVersion?: ApiVersion;
}

export interface ApiVersion {
  readonly header: string;
  readonly value: string;
  readonly values: readonly string[];
}

/** Refuses an operation newer than the pinned API version, or a version the SDK does not know. */
export function checkApiVersion(version: ApiVersion | undefined, operation: string, since: string | undefined): void {
  if (version === undefined) return;
  const pinned = version.values.indexOf(version.value);
  if (pinned < 0) throw new ArgumentError(`unknown API version ${version.value}; this SDK knows ${version.values.join(", ")}`);
  if (since !== undefined && version.values.indexOf(since) > pinned) {
    throw new ArgumentError(`${operation} needs API version ${since} or later; this client uses ${version.value}`);
  }
}

const UNKNOWN_SDK: SdkInfo = { name: "", version: "", language: "typescript" };

export interface CallOptions {
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly headers?: Readonly<Record<string, string>>;
  readonly baseUrl?: string;
  /**
   * Calls this URL instead of the one built from the path and query (the next page a Link header named); a path that
   * starts with "/" is taken from the base URL's origin, any other relative URL is put after the base URL.
   */
  readonly url?: string;
}

/** A URL from the API (a Link header, say) resolved against the base URL. */
export function resolveUrl(base: string, url: string): string {
  if (/^https?:\/\//i.test(url)) return url;
  if (url.startsWith("//")) return `${base.replace(/^(https?:).*$/i, "$1")}${url}`;
  if (url.startsWith("/")) return `${base.replace(/^(https?:\/\/[^/]+).*$/i, "$1")}${url}`;
  return `${base.replace(/\/+$/, "")}/${url}`;
}

export interface RawResult<R> {
  readonly data: R;
  readonly response: HttpResponse;
}

export type Args = Readonly<Record<string, unknown>>;

const JSON_TYPE = "application/json";
const EVENTS_TYPE = "text/event-stream";
const BYTES_TYPE = "application/octet-stream";
const FIRST_SUCCESS = 200;
const LAST_SUCCESS = 299;

async function encodeBody(kind: BodyKind | undefined, value: unknown, encode: OperationSpec<unknown>["encode"]): Promise<{ content: Uint8Array; type: string } | undefined> {
  if (kind === undefined || value === undefined) return undefined;
  if (kind === "json") return { content: encodeJson(encode === undefined ? value : encode(value as never)), type: JSON_TYPE };
  if (kind === "multipart") return encodeMultipart(value as MultipartForm);
  return { content: await collectBytes(value as RequestBody), type: BYTES_TYPE };
}

async function buildRequest(runtime: ClientRuntime, spec: OperationSpec<unknown>, args: Args, options: CallOptions): Promise<HttpRequest> {
  const params = (location: ParamSpec["in"]): readonly ParamSpec[] => spec.params.filter((param) => param.in === location);
  // Arguments are read under the parameter's name in code and sent under its wire name.
  const pathParams = Object.fromEntries(params("path").map((param) => [param.wire ?? param.name, args[param.name] as QueryScalar]));
  const query = params("query").map((param): [string, QueryValue] => [param.wire ?? param.name, args[param.name] as QueryValue]);
  const headerParams = params("header").flatMap((param): [string, string][] => {
    const value = args[param.name];
    return value === undefined ? [] : [[param.wire ?? param.name, String(value)]];
  });

  const body = await encodeBody(spec.body, args["body"], spec.encode);
  const headers: [string, string][] = [
    ["accept", spec.result === "events" ? EVENTS_TYPE : spec.result === "bytes" || spec.result === "stream" ? "*/*" : JSON_TYPE],
    ...(body === undefined ? [] : [["content-type", body.type] as [string, string]]),
    ...(runtime.apiVersion === undefined ? [] : [[runtime.apiVersion.header, runtime.apiVersion.value] as [string, string]]),
    ...headerParams,
    ...Object.entries(options.headers ?? {}),
  ];
  const base = options.baseUrl ?? runtime.baseUrl;
  const url = options.url === undefined ? buildUrl(base, spec.path, pathParams, query) : resolveUrl(base, options.url);
  return headers.reduce((request, [name, value]) => request.withHeader(name, value), new HttpRequest(spec.method, url, [], body?.content));
}

async function singleChunk(bytes: Uint8Array): Promise<AsyncIterable<Uint8Array>> {
  return (async function* chunks(): AsyncGenerator<Uint8Array> {
    yield bytes;
  })();
}

async function readResult<R>(spec: OperationSpec<R>, response: HttpResponse): Promise<R> {
  switch (spec.result) {
    case "json": {
      const value = await response.json();
      return spec.decode === undefined ? (value as R) : spec.decode(value, "$");
    }
    case "bytes":
      return (await response.bytes()) as R;
    case "stream":
      return (await singleChunk(await response.bytes())) as R;
    case "events":
      return decodeEvents(parseEvents(response.chunks()), spec.decodeEvent) as R;
    default:
      return undefined as R;
  }
}

async function errorFor(spec: OperationSpec<unknown>, response: HttpResponse): Promise<ApiError> {
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    body = await response.text();
  }
  const factory = spec.errors[response.status];
  return factory === undefined ? new ApiError(response.status, body, response) : factory(response.status, body, response);
}

function lookup(registry: Readonly<Record<string, MiddlewareEntry>>, name: string): MiddlewareEntry {
  const found = registry[name];
  if (found === undefined) throw new Error(`unknown middleware ${name}`);
  return found;
}

export async function callOperation<R>(runtime: ClientRuntime, spec: OperationSpec<R>, args: Args, options: CallOptions = {}): Promise<RawResult<R>> {
  checkApiVersion(runtime.apiVersion, spec.name, spec.since);
  const request = await buildRequest(runtime, spec as OperationSpec<unknown>, args, options);
  const timeoutMs = options.timeoutMs ?? runtime.timeoutMs;
  const sendOptions: SendOptions = {
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    ...(spec.result === "events" ? { stream: true } : {}),
  };
  const send: Next = (current) => runtime.transport(current, sendOptions);
  const emit = createEmitter(runtime.listeners);
  const observer = observeCall(emit, runtime.clock, runtime.tracer, { name: spec.name, method: spec.method, path: spec.path }, request);
  const base: ContextBase = {
    operation: { name: spec.name, method: spec.method, path: spec.path },
    sdk: runtime.sdk ?? UNKNOWN_SDK,
    clock: runtime.clock,
    state: runtime.state,
    emit,
    request: (method, url) => new HttpRequest(method, url),
    send,
  };
  const entries = [...runtime.middleware, ...spec.use.map((name) => lookup(runtime.registry, name)), ...runtime.userMiddleware];
  const handlers: Handler[] = entries.map((item) => (current, next) => item.run(current, next, base));

  let response: HttpResponse;
  try {
    response = await runPipeline(handlers, observer.request, observer.wrap(send));
  } catch (error: unknown) {
    observer.fail(error);
    throw error;
  }
  if (response.status < FIRST_SUCCESS || response.status > LAST_SUCCESS) {
    const error = await errorFor(spec as OperationSpec<unknown>, response);
    observer.fail(error);
    throw error;
  }
  observer.ok(response);
  return { data: await readResult(spec, response), response };
}
// @end
