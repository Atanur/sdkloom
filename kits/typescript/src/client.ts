// sdkloom TypeScript kit: calling one operation.

import { createEmitter, type Clock, type Context, type ContextBase, type EventListener, type SdkInfo, type State } from "./context.ts";
import { ApiError, type ErrorFactory } from "./errors.ts";
import { encodeForm } from "./form.ts";
import { readHeaders, type HeaderSpec } from "./headers.ts";
import { ArgumentError, buildUrl, HttpRequest, INSPECT, REDACTED, type HttpResponse, type QueryScalar, type QueryValue, type RequestBody } from "./http.ts";
import { DecodeError, encodeJson, type Decoder } from "./models.ts";
import { checkParts, encodeMultipart, type MultipartForm, type PartSpec } from "./multipart.ts";
import { runPipeline, type Handler, type Next } from "./pipeline.ts";
import { observeCall, type Tracer } from "./observe.ts";
import { DEFAULT_MAX_REDIRECTS, followRedirects, sendWithRetries, type RetryPolicy } from "./resilience.ts";
import { decodeEvents, parseEvents } from "./sse.ts";
import type { SendOptions, Transport } from "./transport.ts";

// @block       client.call
// @summary     Sends one operation: refuses one newer than the pinned API version, builds URL, headers (with the API version) and body, runs the middleware chain, sends it (retrying and following redirects as the client and call options say) and turns the response into a result or an error. A stream body is passed to the transport unread and a stream result is the response body as it arrives; a bytes result is read whole.
// @versions    >=18
// @source      [1] https://www.rfc-editor.org/rfc/rfc9110#section-15.5
// @quote       [1] "The 4xx (Client Error) class of status code indicates that the client seems to have erred."
// @source      [2] https://www.rfc-editor.org/rfc/rfc9110#section-15.6
// @quote       [2] "The 5xx (Server Error) class of status code indicates that the server is aware that it has erred or is incapable of performing the requested method."
// @retrieved   2026-12-05
// @tests       tests/client.test.ts
// @tests       tests/stream.test.ts
// @requirement SDKL-ERR-001
// @requirement SDKL-PIPE-001
// @requirement SDKL-OBS-001
// @requirement SDKL-HTTP-016
// @requirement SDKL-CALL-001
export type Middleware<C> = (request: HttpRequest, next: Next, ctx: Context<C>) => Promise<HttpResponse>;

export interface MiddlewareEntry {
  readonly name: string;
  readonly run: (request: HttpRequest, next: Next, base: ContextBase) => Promise<HttpResponse>;
}

/**
 * A credential config field: the secret as text, or a function that returns it, synchronously or not (a token
 * provider backed by Vault, AWS STS, or a GCP or Azure workload identity). The function runs before every request the
 * middleware handles, so it should cache what it fetches.
 */
export type Credential = string | (() => string | Promise<string>);

/** A credential provider failed or gave something that is not text; the call is not sent. */
export class CredentialError extends Error {
  constructor(middleware: string, field: string, cause?: unknown) {
    const reason = cause === undefined ? "did not return text" : `failed: ${cause instanceof Error ? cause.message : String(cause)}`;
    super(`the credential ${field} of middleware ${middleware} ${reason}`, cause === undefined ? undefined : { cause });
    this.name = "CredentialError";
  }
}

/** A middleware's configuration as the SDK user gives it: a text field may also be a credential provider. */
export type Configured<C> = { readonly [K in keyof C]: C[K] | (string extends C[K] ? Credential : never) };

/** Binds a middleware to its configuration. */
export function entry<C>(name: string, middleware: Middleware<C>, config: Configured<C>): MiddlewareEntry {
  // The middleware reads ctx.config as is; console.log and JSON.stringify of it show "[REDACTED]": it holds secrets.
  const hidden = (typeof config === "object" && config !== null ? hideConfig(config) : config) as C;
  const providers = typeof config === "object" && config !== null ? Object.entries(config).filter(([, value]) => typeof value === "function") : [];
  if (providers.length === 0) return { name, run: (request, next, base) => middleware(request, next, { ...base, config: hidden }) };
  return {
    name,
    run: async (request, next, base) => {
      const resolved: Record<string, unknown> = { ...(config as object) };
      for (const [field, provider] of providers) resolved[field] = await resolveCredential(name, field, provider as () => unknown);
      return middleware(request, next, { ...base, config: hideConfig(resolved) as C });
    },
  };
}

async function resolveCredential(middleware: string, field: string, provider: () => unknown): Promise<string> {
  let value: unknown;
  try {
    value = await provider();
  } catch (error: unknown) {
    throw new CredentialError(middleware, field, error);
  }
  if (typeof value !== "string") throw new CredentialError(middleware, field);
  return value;
}

function hideConfig<C extends object>(config: C): C {
  const copy = { ...config };
  Object.defineProperty(copy, INSPECT, { enumerable: false, value: () => REDACTED });
  Object.defineProperty(copy, "toJSON", { enumerable: false, value: () => REDACTED });
  return copy;
}

export type BodyKind = "json" | "form" | "bytes" | "stream" | "multipart";

/** What a successful response holds: a body kind (a form is only a request body), text, or a stream of server-sent events. */
export type ResultKind = Exclude<BodyKind, "form" | "multipart"> | "text" | "events";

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
  /** The Content-Type of the body when it is not the default of its kind (application/merge-patch+json). */
  readonly contentType?: string;
  /** The parts of a typed multipart body; without them any parts are accepted. */
  readonly parts?: readonly PartSpec[];
  readonly result?: ResultKind;
  /** The Accept header, when it is not the default of the result kind. */
  readonly accept?: string;
  /** The result may be absent: a 204 No Content or an empty body gives undefined. */
  readonly optional?: boolean;
  /** The response headers handed over, typed, next to the result. */
  readonly headers?: readonly HeaderSpec[];
  readonly decode?: Decoder<R>;
  /** Turns the body from the SDK's model into the JSON it is sent as (fields sent under other names); without it the body is sent as it is. */
  readonly encode?: (value: never) => unknown;
  /** For an events result: reads each event's JSON data; without it the data stays text. */
  readonly decodeEvent?: Decoder<unknown>;
  readonly errors: Readonly<Record<number, ErrorFactory>>;
  /** Operation-level middleware names, looked up in the client's registry. */
  readonly use: readonly string[];
  /** SDK-wide middleware this operation does not run (a public endpoint leaves out authentication). */
  readonly skip?: readonly string[];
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
  /** The built-in retry policy; absent or maxRetries 0: no retries. */
  readonly retry?: RetryPolicy;
  /** Redirects followed per attempt; 5 when absent, 0 turns following off. */
  readonly maxRedirects?: number;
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
  /** This call's timeout for each attempt, in milliseconds, instead of the client's. */
  readonly timeoutMs?: number;
  /** Cancels the call: the request in flight and any wait before a retry. */
  readonly signal?: AbortSignal;
  /** Extra headers for this call; they replace headers of the same name. */
  readonly headers?: Readonly<Record<string, string>>;
  /** This call's retry policy, instead of the client's. */
  readonly retry?: RetryPolicy;
  /** Sent in the retry policy's idempotency header (Idempotency-Key) on every attempt; lets a POST or PATCH be retried. */
  readonly idempotencyKey?: string;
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

export interface RawResult<R, H = Readonly<Record<string, never>>> {
  readonly data: R;
  readonly response: HttpResponse;
  /** The response headers the operation declares, by name, converted to their types. */
  readonly headers: H;
}

export type Args = Readonly<Record<string, unknown>>;

const JSON_TYPE = "application/json";
const EVENTS_TYPE = "text/event-stream";
const BYTES_TYPE = "application/octet-stream";
const FIRST_SUCCESS = 200;
const LAST_SUCCESS = 299;

function encodeBody(spec: OperationSpec<unknown>, value: unknown): { content: RequestBody; type: string } | undefined {
  const { body: kind, encode } = spec;
  if (kind === undefined || value === undefined) return undefined;
  if (kind === "json") return { content: encodeJson(encode === undefined ? value : encode(value as never)), type: spec.contentType ?? JSON_TYPE };
  if (kind === "form") return encodeForm(encode === undefined ? value : encode(value as never));
  if (kind === "multipart") return encodeMultipart(spec.parts === undefined ? (value as MultipartForm) : checkParts(value as MultipartForm, spec.parts));
  // bytes and stream bodies go as they are: a stream is read only while it is sent, never collected first.
  return { content: value as RequestBody, type: spec.contentType ?? BYTES_TYPE };
}

function acceptFor(spec: OperationSpec<unknown>): string {
  if (spec.accept !== undefined) return spec.accept;
  if (spec.result === "events") return EVENTS_TYPE;
  return spec.result === "bytes" || spec.result === "stream" ? "*/*" : JSON_TYPE;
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

  const body = encodeBody(spec, args["body"]);
  const headers: [string, string][] = [
    ["accept", acceptFor(spec)],
    ...(body === undefined ? [] : [["content-type", body.type] as [string, string]]),
    ...(runtime.apiVersion === undefined ? [] : [[runtime.apiVersion.header, runtime.apiVersion.value] as [string, string]]),
    ...headerParams,
    ...Object.entries(options.headers ?? {}),
  ];
  const base = options.baseUrl ?? runtime.baseUrl;
  const url = options.url === undefined ? buildUrl(base, spec.path, pathParams, query) : resolveUrl(base, options.url);
  return headers.reduce((request, [name, value]) => request.withHeader(name, value), new HttpRequest(spec.method, url, [], body?.content));
}

/** No content follows a 204 or 205, and a HEAD answer has none. */
const NO_CONTENT = new Set([204, 205]);

/**
 * A JSON result whose response has no body: a nullable result (its decoder accepts the missing value) reads as null,
 * any other is a DecodeError that names the missing body.
 */
function readNoBody<R>(spec: OperationSpec<R>, response: HttpResponse): R {
  try {
    if (spec.decode !== undefined) return spec.decode(undefined, "$");
  } catch (error) {
    if (!(error instanceof DecodeError)) throw error;
  }
  throw new DecodeError("$", `expected a JSON body, got none (status ${response.status})`);
}

async function readResult<R>(spec: OperationSpec<R>, response: HttpResponse): Promise<R> {
  if (spec.result === undefined || spec.result === "events") return spec.result === "events" ? (decodeEvents(parseEvents(response.chunks()), spec.decodeEvent) as R) : (undefined as R);
  // A stream result is the body as it arrives: nothing is read here, not even to see whether it is empty.
  if (spec.result === "stream") return response.chunks() as R;
  const empty = NO_CONTENT.has(response.status) || (await response.bytes()).length === 0;
  if (empty && spec.optional === true) return undefined as R;
  switch (spec.result) {
    case "json": {
      if (empty) return readNoBody(spec, response);
      const value = await response.json();
      return spec.decode === undefined ? (value as R) : spec.decode(value, "$");
    }
    case "text":
      return (empty ? "" : await response.text()) as R;
    case "bytes":
      return (await response.bytes()) as R;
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

export async function callOperation<R, H = Readonly<Record<string, never>>>(runtime: ClientRuntime, spec: OperationSpec<R>, args: Args, options: CallOptions = {}): Promise<RawResult<R, H>> {
  checkApiVersion(runtime.apiVersion, spec.name, spec.since);
  const request = await buildRequest(runtime, spec as OperationSpec<unknown>, args, options);
  const timeoutMs = options.timeoutMs ?? runtime.timeoutMs;
  const sendOptions: SendOptions = {
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    ...(spec.result === "events" || spec.result === "stream" ? { stream: true } : {}),
  };
  const send: Next = (current) => runtime.transport(current, sendOptions);
  const maxRedirects = runtime.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
  const redirecting: Next = (current) => followRedirects(current, send, maxRedirects);
  const emit = createEmitter(runtime.listeners);
  const observer = observeCall(emit, runtime.clock, runtime.tracer, { name: spec.name, method: spec.method, path: spec.path }, request);
  const attempt = observer.wrap(redirecting);
  const last: Next = (current) =>
    sendWithRetries(current, attempt, {
      policy: options.retry ?? runtime.retry,
      clock: runtime.clock,
      ...(options.idempotencyKey === undefined ? {} : { idempotencyKey: options.idempotencyKey }),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
  const base: ContextBase = {
    operation: { name: spec.name, method: spec.method, path: spec.path },
    sdk: runtime.sdk ?? UNKNOWN_SDK,
    clock: runtime.clock,
    state: runtime.state,
    emit,
    request: (method, url) => new HttpRequest(method, url),
    send,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  };
  const sdkWide = spec.skip === undefined ? runtime.middleware : runtime.middleware.filter((item) => !(spec.skip ?? []).includes(item.name));
  const entries = [...sdkWide, ...spec.use.map((name) => lookup(runtime.registry, name)), ...runtime.userMiddleware];
  const handlers: Handler[] = entries.map((item) => (current, next) => item.run(current, next, base));

  let response: HttpResponse;
  try {
    response = await runPipeline(handlers, observer.request, last);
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
  const data = await readResult(spec, response);
  return { data, response, headers: (spec.headers === undefined ? {} : readHeaders(response, spec.headers)) as H };
}
// @end
