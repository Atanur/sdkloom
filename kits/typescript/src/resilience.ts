// sdkloom TypeScript kit: redirects and retries around the transport (spec/resilience.md).

import type { Clock } from "./context.ts";
import { TransportError } from "./errors.ts";
import { randomUUID } from "./helpers.ts";
import { collectBytes, HttpRequest, type HttpResponse } from "./http.ts";

// @block       client.redirect
// @summary     Follows 301, 302, 303, 307 and 308 itself (transports never do), up to maxRedirects per attempt: Location resolved against the request URL, never from https to http, 303 (and 301 or 302 for anything but GET or HEAD) turned into a GET without a body, and Authorization, Cookie and Proxy-Authorization removed for good once the origin changes.
// @versions    >=18
// @source      [1] https://www.rfc-editor.org/rfc/rfc9110#section-15.4
// @quote       [1] "The 3xx (Redirection) class of status code indicates that further action needs to be taken by the user agent in order to fulfill the request."
// @source      [2] https://www.rfc-editor.org/rfc/rfc9110#section-15.4
// @quote       [2] "this includes but is not limited to Authorization and Cookie"
// @source      [3] https://developer.mozilla.org/en-US/docs/Web/API/URL/URL
// @quote       [3] "The URL() constructor returns a newly created URL object representing the URL defined by the parameters."
// @retrieved   2026-12-11
// @tests       tests/resilience.test.ts
// @requirement SDKL-HTTP-014
export const DEFAULT_MAX_REDIRECTS = 5;

const REDIRECTS: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);
const CREDENTIAL_HEADERS = ["authorization", "cookie", "proxy-authorization"] as const;
const BODY_HEADERS = ["content-type", "content-length"] as const;
const SEE_OTHER = 303;
const KEEPS_METHOD: ReadonlySet<number> = new Set([307, 308]);

/** scheme://host:port with the scheme's default port filled in, lower case; undefined for a URL that does not parse. */
export function originOf(url: string): string | undefined {
  try {
    const parsed = new URL(url);
    const port = parsed.port !== "" ? parsed.port : parsed.protocol === "https:" ? "443" : parsed.protocol === "http:" ? "80" : "";
    return `${parsed.protocol}//${parsed.hostname}:${port}`.toLowerCase();
  } catch {
    return undefined;
  }
}

/** The request a redirect leads to, or undefined when it is not followed (no Location, a downgrade to http, a bad URL). */
export function redirectedRequest(request: HttpRequest, response: HttpResponse): HttpRequest | undefined {
  const location = response.header("location");
  if (!REDIRECTS.has(response.status) || location === undefined || location === "") return undefined;
  let target: URL;
  try {
    target = new URL(location, request.url);
  } catch {
    return undefined;
  }
  if (target.protocol !== "http:" && target.protocol !== "https:") return undefined;
  if (request.url.toLowerCase().startsWith("https:") && target.protocol === "http:") return undefined;
  const toGet = response.status === SEE_OTHER || (!KEEPS_METHOD.has(response.status) && request.method !== "GET" && request.method !== "HEAD");
  const method = toGet && request.method !== "HEAD" ? "GET" : request.method;
  const sameOrigin = originOf(request.url) === originOf(target.href);
  const dropped: readonly string[] = [...(sameOrigin ? [] : CREDENTIAL_HEADERS), ...(toGet ? BODY_HEADERS : [])];
  const headers = request.headers.filter(([name]) => !dropped.includes(name.toLowerCase()));
  return new HttpRequest(method, target.href, headers, toGet ? undefined : request.body);
}

/** Sends a request through `send`, following redirects as above; the last 3xx is the response once the limit is reached. */
export async function followRedirects(request: HttpRequest, send: (request: HttpRequest) => Promise<HttpResponse>, maxRedirects: number): Promise<HttpResponse> {
  let current = request;
  let response = await send(current);
  for (let followed = 0; followed < maxRedirects; followed += 1) {
    const next = redirectedRequest(current, response);
    if (next === undefined) return response;
    current = next;
    response = await send(current);
  }
  return response;
}
// @end

// @block       client.retry
// @summary     The built-in retry policy (off by default): a 408, 429 or 5xx response or a network or timeout transport error is sent again, up to maxRetries, after min(maxDelayMs, initialDelayMs * 2^(n-1)) with jitter or the response's Retry-After (delta-seconds or HTTP-date, capped at maxDelayMs), on the client's clock; POST and PATCH only with an idempotency key (the same on every attempt) or retryNonIdempotent; a cancelled call stops waiting.
// @versions    >=18
// @source      [1] https://www.rfc-editor.org/rfc/rfc9110#section-10.2.3
// @quote       [1] "The Retry-After field value can be either an HTTP-date or a number of seconds to delay after receiving the response."
// @source      [2] https://www.rfc-editor.org/rfc/rfc9110#section-9.2.2
// @quote       [2] "Of the request methods defined by this specification, PUT, DELETE, and safe request methods are idempotent."
// @source      [3] https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Date/parse
// @quote       [3] "The Date.parse() static method parses a string representation of a date, and returns the date's timestamp."
// @retrieved   2026-12-11
// @tests       tests/resilience.test.ts
// @requirement SDKL-RETRY-001
// @requirement SDKL-RETRY-002
// @requirement SDKL-RETRY-003
// @requirement SDKL-LIFE-002
export interface RetryPolicy {
  /** Retries after the first attempt. Defaults to 0: no retries. */
  readonly maxRetries?: number;
  /** The delay before the first retry; it doubles each time. Defaults to 500. */
  readonly initialDelayMs?: number;
  /** The longest delay, also the cap for Retry-After. Defaults to 30000. */
  readonly maxDelayMs?: number;
  /** Multiply each backoff delay by a random factor in [0.5, 1). Defaults to true. */
  readonly jitter?: boolean;
  /** Retry POST and PATCH even without an idempotency key. Defaults to false. */
  readonly retryNonIdempotent?: boolean;
  /** The header an idempotency key is sent in. Defaults to "Idempotency-Key". */
  readonly idempotencyHeader?: string;
  /** Give a POST or PATCH without a key a random one, the same on every attempt. Defaults to false. */
  readonly autoIdempotencyKey?: boolean;
}

export const DEFAULT_RETRY_POLICY: Required<RetryPolicy> = {
  maxRetries: 0,
  initialDelayMs: 500,
  maxDelayMs: 30000,
  jitter: true,
  retryNonIdempotent: false,
  idempotencyHeader: "Idempotency-Key",
  autoIdempotencyKey: false,
};

const IDEMPOTENT_METHODS: ReadonlySet<string> = new Set(["GET", "HEAD", "OPTIONS", "PUT", "DELETE", "TRACE"]);
const KEYED_METHODS: ReadonlySet<string> = new Set(["POST", "PATCH"]);
const REQUEST_TIMEOUT = 408;
const TOO_MANY_REQUESTS = 429;
const FIRST_SERVER_ERROR = 500;
const LAST_SERVER_ERROR = 599;
const MS_PER_SECOND = 1000;
const JITTER_FLOOR = 0.5;

/** True for 408, 429 and every 5xx: the same request may succeed later. */
export function retryableStatus(status: number): boolean {
  return status === REQUEST_TIMEOUT || status === TOO_MANY_REQUESTS || (status >= FIRST_SERVER_ERROR && status <= LAST_SERVER_ERROR);
}

/** The wait a Retry-After value asks for, in ms from `nowMs`, at least 0; undefined when it is neither form. */
export function parseRetryAfter(value: string | undefined, nowMs: number): number | undefined {
  if (value === undefined) return undefined;
  const text = value.trim();
  if (/^\d+$/.test(text)) return Number(text) * MS_PER_SECOND;
  // An HTTP-date always names its day and month in letters (IMF-fixdate, RFC 850 or asctime).
  if (!/[A-Za-z]/.test(text)) return undefined;
  const at = Date.parse(text);
  return Number.isNaN(at) ? undefined : Math.max(0, at - nowMs);
}

/** The delay before attempt n + 1 (n from 1), from Retry-After or the backoff. `random` gives a number in [0, 1). */
export function retryDelayMs(policy: Required<RetryPolicy>, attempt: number, response: HttpResponse | undefined, nowMs: number, random: () => number = Math.random): number {
  const asked = parseRetryAfter(response?.header("retry-after"), nowMs);
  if (asked !== undefined) return Math.min(asked, policy.maxDelayMs);
  const backoff = Math.min(policy.maxDelayMs, policy.initialDelayMs * 2 ** (attempt - 1));
  return policy.jitter ? backoff * (JITTER_FLOOR + (1 - JITTER_FLOOR) * random()) : backoff;
}

/** The policy with every field the caller left out at its default. */
export function resolvePolicy(policy: RetryPolicy | undefined): Required<RetryPolicy> {
  const given = Object.fromEntries(Object.entries(policy ?? {}).filter(([, value]) => value !== undefined));
  return { ...DEFAULT_RETRY_POLICY, ...given };
}

/** Waits on the clock; a cancelled call stops waiting with TransportError("aborted"). */
async function pause(clock: Clock, ms: number, signal: AbortSignal | undefined): Promise<void> {
  if (signal === undefined) return clock.sleep(ms);
  if (signal.aborted) throw new TransportError("aborted");
  let onAbort: (() => void) | undefined;
  const cancelled = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(new TransportError("aborted"));
    signal.addEventListener("abort", onAbort);
  });
  try {
    await Promise.race([clock.sleep(ms), cancelled]);
  } finally {
    if (onAbort !== undefined) signal.removeEventListener("abort", onAbort);
  }
}

export interface RetryOptions {
  readonly policy: RetryPolicy | undefined;
  readonly idempotencyKey?: string;
  readonly clock: Clock;
  readonly signal?: AbortSignal;
  /** A number in [0, 1) for the jitter; Math.random by default. */
  readonly random?: () => number;
}

/** The request with its idempotency key: the call's, else a new one when the policy makes them. */
function keyed(request: HttpRequest, policy: Required<RetryPolicy>, key: string | undefined): HttpRequest {
  if (key !== undefined) return request.withHeader(policy.idempotencyHeader, key);
  const missing = request.header(policy.idempotencyHeader) === undefined;
  return policy.autoIdempotencyKey && missing && KEYED_METHODS.has(request.method) ? request.withHeader(policy.idempotencyHeader, randomUUID()) : request;
}

/** Sends the request through `send`, retrying as the policy says; the last outcome is returned or thrown. */
export async function sendWithRetries(request: HttpRequest, send: (request: HttpRequest) => Promise<HttpResponse>, options: RetryOptions): Promise<HttpResponse> {
  const policy = resolvePolicy(options.policy);
  const prepared = keyed(request, policy, options.idempotencyKey);
  const repeatable = IDEMPOTENT_METHODS.has(prepared.method) || prepared.header(policy.idempotencyHeader) !== undefined || policy.retryNonIdempotent;
  if (policy.maxRetries <= 0 || !repeatable) return send(prepared);
  // A streamed body can be read once: it is read here so that every attempt sends the same bytes.
  const body = prepared.body === undefined || prepared.body instanceof Uint8Array ? prepared.body : await collectBytes(prepared.body);
  const fixed = body === prepared.body ? prepared : prepared.withBody(body);
  for (let attempt = 1; ; attempt += 1) {
    let response: HttpResponse | undefined;
    try {
      response = await send(fixed);
    } catch (error: unknown) {
      const retryable = error instanceof TransportError && error.retryable && options.signal?.aborted !== true;
      if (!retryable || attempt > policy.maxRetries) throw error;
    }
    if (response !== undefined && (!retryableStatus(response.status) || attempt > policy.maxRetries)) return response;
    await pause(options.clock, retryDelayMs(policy, attempt, response, options.clock.now(), options.random), options.signal);
  }
}
// @end
