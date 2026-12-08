// sdkloom TypeScript kit: request lifecycle events, W3C trace context and a tracer hook. No dependencies.

import type { Clock, EventFields, EventListener, OperationInfo } from "./context.ts";
import { LISTENER_ERROR } from "./context.ts";
import { requestIdOf } from "./errors.ts";
import type { HttpRequest, HttpResponse } from "./http.ts";
import type { Next } from "./pipeline.ts";

// @block       observe.lifecycle
// @summary     Built-in request lifecycle events (request.start, request.retry, request.end, request.error) with operation, method, path, query-free url, attempt, status, durationMs and requestId, a W3C traceparent formatter and parser, and a Tracer hook that adapts to OpenTelemetry or any logger without a dependency.
// @versions    >=18
// @source      [1] https://www.w3.org/TR/trace-context/
// @quote       [1] "The traceparent HTTP header field identifies the incoming request in a tracing system."
// @source      [2] https://developer.mozilla.org/en-US/docs/Web/API/Crypto/getRandomValues
// @quote       [2] "The Crypto.getRandomValues() method lets you get cryptographically strong random values."
// @retrieved   2026-12-08
// @tests       tests/observe.test.ts
// @requirement SDKL-OBS-001
// @requirement SDKL-OBS-002
export const REQUEST_START = "request.start";
export const REQUEST_RETRY = "request.retry";
export const REQUEST_END = "request.end";
export const REQUEST_ERROR = "request.error";

/** What a span learns when its call finishes. `error` is set when the call failed. */
export interface SpanResult {
  readonly status?: number;
  readonly requestId?: string;
  readonly attempts: number;
  readonly durationMs: number;
  readonly error?: string;
}

/** One traced call. `traceparent`, when set, is sent as the traceparent header. */
export interface Span {
  readonly traceparent?: string;
  end(result: SpanResult): void;
}

/** Starts a span per call; adapts to OpenTelemetry (`tracer.startSpan(name, { attributes })`) or to a logger. */
export interface Tracer {
  startSpan(name: string, attributes: EventFields): Span;
}

export interface Traceparent {
  readonly traceId: string;
  readonly spanId: string;
  readonly sampled: boolean;
}

const HEX = /^[0-9a-f]+$/;
const TRACE_ID_LENGTH = 32;
const SPAN_ID_LENGTH = 16;
const FLAGS_LENGTH = 2;
const SAMPLED_FLAG = 1;
const PARTS = 4;

function randomHex(length: number): string {
  const bytes = new Uint8Array(length / 2);
  const crypto = (globalThis as { readonly crypto?: { getRandomValues?(array: Uint8Array): Uint8Array } }).crypto;
  if (crypto?.getRandomValues !== undefined) crypto.getRandomValues(bytes);
  else bytes.forEach((_, index) => (bytes[index] = Math.floor(Math.random() * 256)));
  const text = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return /^0+$/.test(text) ? `${text.slice(0, -1)}1` : text;
}

/** A random 32-hex-digit trace id that is not all zeros. */
export function newTraceId(): string {
  return randomHex(TRACE_ID_LENGTH);
}

/** A random 16-hex-digit span id that is not all zeros. */
export function newSpanId(): string {
  return randomHex(SPAN_ID_LENGTH);
}

/** "00-<trace id>-<span id>-<flags>"; the ids must be lower-case hex of the right length and not all zeros. */
export function formatTraceparent(traceId: string, spanId: string, sampled = true): string {
  if (!isId(traceId, TRACE_ID_LENGTH)) throw new RangeError("trace id must be 32 lower-case hex digits and not all zeros");
  if (!isId(spanId, SPAN_ID_LENGTH)) throw new RangeError("span id must be 16 lower-case hex digits and not all zeros");
  return `00-${traceId}-${spanId}-${sampled ? "01" : "00"}`;
}

/** A new traceparent with random ids. */
export function newTraceparent(sampled = true): string {
  return formatTraceparent(newTraceId(), newSpanId(), sampled);
}

function isId(value: string, length: number): boolean {
  return value.length === length && HEX.test(value) && !/^0+$/.test(value);
}

/** Reads a traceparent header; undefined when it is malformed (so a caller starts a new trace). */
export function parseTraceparent(value: string): Traceparent | undefined {
  const parts = value.trim().split("-");
  const [version, traceId, spanId, flags] = parts;
  if (version === undefined || traceId === undefined || spanId === undefined || flags === undefined) return undefined;
  if (version.length !== FLAGS_LENGTH || !HEX.test(version) || version === "ff") return undefined;
  if (version === "00" && parts.length !== PARTS) return undefined;
  if (parts.length < PARTS || !isId(traceId, TRACE_ID_LENGTH) || !isId(spanId, SPAN_ID_LENGTH)) return undefined;
  if (flags.length !== FLAGS_LENGTH || !HEX.test(flags)) return undefined;
  return { traceId, spanId, sampled: (parseInt(flags, 16) & SAMPLED_FLAG) === SAMPLED_FLAG };
}

/** A URL without its query string and fragment: both can carry credentials. */
export function safeUrl(url: string): string {
  return url.replace(/[?#].*$/s, "");
}

/** A listener that writes every event to a structured logger: "error" for request.error, "warn" for request.retry, else "info". */
export function logListener(log: (level: "info" | "warn" | "error", message: string, fields: EventFields) => void): EventListener {
  return (name, fields) => log(name === REQUEST_ERROR ? "error" : name === REQUEST_RETRY ? "warn" : "info", name, fields);
}

export interface CallObserver {
  /** The request, with a traceparent header when the tracer's span has one and the request has none. */
  readonly request: HttpRequest;
  /** Counts transport attempts; every attempt after the first reports request.retry. */
  wrap(send: Next): Next;
  /** The final response was a 2xx. */
  ok(response: HttpResponse): void;
  /** The call failed: an ApiError for a non-2xx response, or any error thrown on the way. */
  fail(error: unknown): void;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

interface Failure {
  readonly status?: number;
  readonly requestId?: string;
}

/** Reports the lifecycle of one call to the listeners and the tracer; neither can break the call. */
export function observeCall(emit: (name: string, fields: EventFields) => void, clock: Clock, tracer: Tracer | undefined, operation: OperationInfo, first: HttpRequest): CallObserver {
  const startedAt = clock.now();
  const base = (request: HttpRequest): Record<string, unknown> => ({ operation: operation.name, method: operation.method, path: operation.path, url: safeUrl(request.url) });
  const report = (event: string, error: unknown): void => emit(LISTENER_ERROR, { event, error: messageOf(error) });
  let span: Span | undefined;
  if (tracer !== undefined) {
    try {
      span = tracer.startSpan(`${operation.method} ${operation.path}`, { "http.request.method": operation.method, "url.full": safeUrl(first.url), "sdkloom.operation": operation.name, "sdkloom.path": operation.path });
    } catch (error: unknown) {
      report("tracer.startSpan", error);
    }
  }
  const request = span?.traceparent === undefined || first.header("traceparent") !== undefined ? first : first.withHeader("traceparent", span.traceparent);
  emit(REQUEST_START, { ...base(request), attempt: 1 });

  let attempts = 0;
  let previous: Record<string, unknown> = {};
  const finish = (event: string, extra: Record<string, unknown>, result: SpanResult): void => {
    emit(event, { ...base(request), attempt: attempts, ...extra, durationMs: result.durationMs });
    try {
      span?.end(result);
    } catch (error: unknown) {
      report("tracer.end", error);
    }
  };
  return {
    request,
    wrap: (send) => async (current) => {
      attempts += 1;
      if (attempts > 1) emit(REQUEST_RETRY, { ...base(current), attempt: attempts, ...previous });
      try {
        const response = await send(current);
        previous = { status: response.status };
        return response;
      } catch (error: unknown) {
        previous = { error: messageOf(error) };
        throw error;
      }
    },
    ok(response) {
      const requestId = requestIdOf(response);
      const durationMs = clock.now() - startedAt;
      finish(REQUEST_END, { status: response.status, ...(requestId === undefined ? {} : { requestId }) }, { status: response.status, attempts, durationMs, ...(requestId === undefined ? {} : { requestId }) });
    },
    fail(error) {
      const { status, requestId } = error as Failure;
      const message = messageOf(error);
      const durationMs = clock.now() - startedAt;
      finish(
        REQUEST_ERROR,
        { ...(status === undefined ? {} : { status }), ...(requestId === undefined ? {} : { requestId }), error: message },
        { ...(status === undefined ? {} : { status }), ...(requestId === undefined ? {} : { requestId }), attempts, durationMs, error: message },
      );
    },
  };
}
// @end
