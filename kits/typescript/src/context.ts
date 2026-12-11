// sdkloom TypeScript kit: the capabilities a middleware receives as ctx.

import type { HttpRequest, HttpResponse } from "./http.ts";

// @block       context.create
// @summary     The capabilities a middleware gets through ctx: clock, per-client state with expiry, and events whose listeners can never break a call.
// @versions    >=18
// @source      [1] https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Date/now
// @quote       [1] "The Date.now() static method returns the number of milliseconds elapsed since the epoch, which is defined as the midnight at the beginning of January 1, 1970, UTC."
// @source      [2] https://developer.mozilla.org/en-US/docs/Web/API/Window/setTimeout
// @quote       [2] "The setTimeout() method of the Window interface sets a timer which executes a function or specified piece of code once the timer expires."
// @source      [3] https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Map
// @quote       [3] "The Map object holds key-value pairs and remembers the original insertion order of the keys."
// @retrieved   2026-12-05
// @tests       tests/client.test.ts
// @requirement SDKL-PIPE-002
export interface Clock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

export const systemClock: Clock = {
  now: () => Date.now(),
  sleep: (ms) =>
    new Promise<void>((resolve) => {
      setTimeout(resolve, ms);
    }),
};

export interface State {
  get(key: string): unknown;
  set(key: string, value: unknown, options?: { readonly ttlMs?: number }): void;
  /** Stores the value only when the key is absent or expired, atomically; true when it stored it. */
  setIfAbsent(key: string, value: unknown, options?: { readonly ttlMs?: number }): boolean;
  delete(key: string): void;
  /** Removes the value only when it is still the text `expected`, atomically. */
  deleteIf(key: string, expected: string): void;
}

export function createState(clock: Clock): State {
  const entries = new Map<string, { readonly value: unknown; readonly expiresAt: number | undefined }>();
  // JavaScript runs one piece of code at a time, so a read followed by a write with no await between them is atomic.
  const read = (key: string): unknown => {
    const entry = entries.get(key);
    if (entry === undefined) return undefined;
    if (entry.expiresAt !== undefined && clock.now() >= entry.expiresAt) {
      entries.delete(key);
      return undefined;
    }
    return entry.value;
  };
  const write = (key: string, value: unknown, ttlMs: number | undefined): void => {
    entries.set(key, { value, expiresAt: ttlMs === undefined ? undefined : clock.now() + ttlMs });
  };
  return {
    get: read,
    set(key, value, options) {
      write(key, value, options?.ttlMs);
    },
    setIfAbsent(key, value, options) {
      if (read(key) !== undefined) return false;
      write(key, value, options?.ttlMs);
      return true;
    },
    delete(key) {
      entries.delete(key);
    },
    deleteIf(key, expected) {
      if (read(key) === expected) entries.delete(key);
    },
  };
}

export type EventFields = Readonly<Record<string, unknown>>;
export type EventListener = (name: string, fields: EventFields) => void;

export const LISTENER_ERROR = "sdkloom.listener_error";

/** Delivers events to every listener; a listener that throws is reported, never propagated. */
export function createEmitter(listeners: readonly EventListener[]): (name: string, fields: EventFields) => void {
  const deliver = (name: string, fields: EventFields, skip: EventListener | undefined): void => {
    const failures: { readonly listener: EventListener; readonly error: unknown }[] = [];
    for (const listener of listeners) {
      if (listener === skip) continue;
      try {
        listener(name, fields);
      } catch (error: unknown) {
        failures.push({ listener, error });
      }
    }
    if (name === LISTENER_ERROR) return;
    failures.forEach(({ listener, error }) =>
      deliver(LISTENER_ERROR, { event: name, error: error instanceof Error ? error.message : String(error) }, listener),
    );
  };
  return (name, fields) => deliver(name, fields, undefined);
}

export interface OperationInfo {
  readonly name: string;
  readonly method: string;
  readonly path: string;
}

/** Which generated SDK a middleware runs in, e.g. for a User-Agent such as "acme-python/1.2.0". */
export interface SdkInfo {
  readonly name: string;
  readonly version: string;
  readonly language: string;
}

export interface Context<C> {
  readonly config: C;
  readonly operation: OperationInfo;
  readonly sdk: SdkInfo;
  readonly clock: Clock;
  readonly state: State;
  emit(name: string, fields: EventFields): void;
  request(method: string, url: string): HttpRequest;
  /** Sends a request straight to the transport, skipping the middleware chain. */
  send(request: HttpRequest): Promise<HttpResponse>;
  /** The call's timeout for each attempt, in milliseconds; absent when the call has none. */
  readonly timeoutMs?: number;
  /** The call's cancellation signal, when the caller gave one. */
  readonly signal?: AbortSignal;
}

export type ContextBase = Omit<Context<never>, "config">;
// @end
