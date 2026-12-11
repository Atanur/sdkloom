// Middleware: the one extension primitive (docs: 08-extensibility).
// Auth, logging, metrics and retries are all written with these types.

import type { Fields, InferFields } from "./types.ts";

export type Headers = readonly (readonly [string, string])[];

/** The request a middleware sees. Immutable: every `with…` method returns a new request. */
export interface SdkRequest {
  readonly method: string;
  readonly url: string;
  readonly headers: Headers;
  header(name: string): string | undefined;
  withHeader(name: string, value: string): SdkRequest;
  withoutHeader(name: string): SdkRequest;
  withUrl(url: string): SdkRequest;
  /** A copy with another body; text is sent as UTF-8. */
  withBody(body: string): SdkRequest;
  /** The body as UTF-8 text, "" without one (to sign it, say). */
  text(): string;
}

/** A JSON body as middleware reads it: fields by name, each any JSON value. */
export interface JsonFields {
  readonly [name: string]: unknown;
}

export interface SdkResponse {
  readonly status: number;
  readonly headers: Headers;
  header(name: string): string | undefined;
  text(): Promise<string>;
  /** The body parsed as JSON; read its fields with \`.name\` (absent fields are undefined). */
  json(): Promise<JsonFields>;
}

export type Next = (request: SdkRequest) => Promise<SdkResponse>;

export interface OperationInfo {
  readonly name: string;
  readonly method: string;
  readonly path: string;
}

export interface Clock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

/** Per-client storage shared by all calls, e.g. for a cached token. */
export interface State {
  get(key: string): unknown;
  set(key: string, value: unknown, options?: { readonly ttlMs?: number }): void;
  /**
   * Stores the value only when the key is absent (or expired), in one atomic step, and says whether it did. Concurrent
   * calls use it as a lease: the one that gets true does the work (fetching a token, say), the others wait for its result.
   */
  setIfAbsent(key: string, value: unknown, options?: { readonly ttlMs?: number }): boolean;
  delete(key: string): void;
  /**
   * Removes the value only when it is still the text `expected`, in one atomic step, so a call never removes what another
   * call stored after it read the key (a fresh token, a lease it does not hold).
   */
  deleteIf(key: string, expected: string): void;
}

/** Which generated SDK the middleware runs in, e.g. for a User-Agent such as "acme-python/1.2.0". */
export interface SdkInfo {
  readonly name: string;
  readonly version: string;
  /** "typescript", "python" or "java". */
  readonly language: string;
}

export interface MiddlewareContext<C> {
  readonly config: C;
  readonly operation: OperationInfo;
  readonly sdk: SdkInfo;
  readonly clock: Clock;
  readonly state: State;
  /** Publishes a structured event; SDK users connect events to their own logs and metrics. */
  emit(name: string, fields: Readonly<Record<string, unknown>>): void;
  request(method: string, url: string): SdkRequest;
  /** Sends a request straight to the transport, skipping the middleware chain. */
  send(request: SdkRequest): Promise<SdkResponse>;
}

export type MiddlewareFn<C> = (request: SdkRequest, next: Next, ctx: MiddlewareContext<C>) => Promise<SdkResponse>;

export interface MiddlewareDef {
  readonly kind: "middleware";
  readonly name: string;
  /** Settings the SDK user passes to the client; available as `ctx.config`. */
  readonly config: Fields;
  readonly doc?: string;
  /** The middleware authenticates requests: an operation's `auth` leaves it out when no alternative names it. */
  readonly auth?: true;
  readonly fn: (...args: never[]) => unknown;
}

export interface MiddlewareOptions<F extends Fields> {
  readonly config?: F;
  readonly doc?: string;
  /** The middleware authenticates requests (see the `auth` of an operation). */
  readonly auth?: boolean;
}

export function middleware<F extends Fields = {}>(name: string, options: MiddlewareOptions<F>, fn: MiddlewareFn<InferFields<F>>): MiddlewareDef {
  return {
    kind: "middleware",
    name,
    config: options.config ?? {},
    ...(options.doc === undefined ? {} : { doc: options.doc }),
    ...(options.auth === true ? { auth: true as const } : {}),
    fn,
  };
}
