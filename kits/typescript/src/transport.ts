// sdkloom TypeScript kit: the transport that sends requests.

import { TransportError } from "./errors.ts";
import { HttpResponse, StreamConsumedError, toReadableStream, type HttpRequest } from "./http.ts";

// @block       transport.interface
// @summary     The pluggable transport: one request in, one response out. Pass another one to use a different HTTP client.
// @versions    >=18
// @source      [1] https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Statements/async_function
// @quote       [1] "The async function declaration creates a binding of a new async function to a given name."
// @retrieved   2026-12-05
// @tests       tests/transport.test.ts
// @requirement SDKL-HTTP-004
export interface SendOptions {
  /** For a streamed response, the time until the headers arrive; the body may then take as long as it needs. */
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  /** Hand a successful response's body over as it arrives instead of reading it first (event streams, stream results). */
  readonly stream?: boolean;
}

export type Transport = ((request: HttpRequest, options: SendOptions) => Promise<HttpResponse>) & {
  /** Releases what the transport holds (pooled connections); a client's close() calls it. */
  readonly close?: () => void | Promise<void>;
};
// @end

// @block       transport.fetch
// @summary     The default transport, built on the global fetch() with timeouts and cancellation; it never follows redirects (the client does, see client.redirect) and hands a 3xx back as it is. A stream request body is sent as it is read (a ReadableStream with duplex "half", chunked); a successful response's body is handed over as it arrives when the caller asks for a stream. Other bodies are read whole. An error the body's source throws is passed on as it is, not as a transport error.
// @versions    >=18
// @source      [1] https://developer.mozilla.org/en-US/docs/Web/API/Window/fetch
// @quote       [1] "The fetch() method of the Window interface starts the process of fetching a resource from the network, returning a promise that is fulfilled once the response is available."
// @source      [2] https://developer.mozilla.org/en-US/docs/Web/API/AbortController
// @quote       [2] "The AbortController interface represents a controller object that allows you to abort one or more Web requests as and when desired."
// @source      [3] https://developer.mozilla.org/en-US/docs/Web/API/Window/setTimeout
// @quote       [3] "The setTimeout() method of the Window interface sets a timer which executes a function or specified piece of code once the timer expires."
// @source      [4] https://developer.mozilla.org/en-US/docs/Web/API/Response/arrayBuffer
// @quote       [4] "The arrayBuffer() method of the Response interface takes a Response stream and reads it to completion."
// @source      [5] https://fetch.spec.whatwg.org/#dom-requestinit-duplex
// @quote       [5] "This member needs to be set when body is a ReadableStream object."
// @source      [6] https://developer.mozilla.org/en-US/docs/Web/API/RequestInit
// @quote       [6] "Automatically follow redirects."
// @retrieved   2026-12-11
// @tests       tests/transport.test.ts
// @tests       tests/stream.test.ts
// @requirement SDKL-HTTP-004
// @requirement SDKL-HTTP-014
// @requirement SDKL-HTTP-016
export function fetchTransport(): Transport {
  return async (request, options) => {
    // Read the signal each time: it can be aborted while the request is in flight.
    const aborted = (): boolean => options.signal?.aborted === true;
    if (aborted()) throw new TransportError("aborted");
    const controller = new AbortController();
    let timedOut = false;
    const onAbort = (): void => controller.abort();
    options.signal?.addEventListener("abort", onAbort);
    const timer =
      options.timeoutMs === undefined
        ? undefined
        : setTimeout(() => {
            timedOut = true;
            controller.abort();
          }, options.timeoutMs);
    const cleanUp = (): void => {
      if (timer !== undefined) clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
    };
    // An error from the body's own source (the caller's stream) is passed on as it is.
    let sourceFailed = false;
    let sourceError: unknown;
    const failure = (error: unknown): unknown =>
      sourceFailed ? sourceError : error instanceof StreamConsumedError ? error : new TransportError(timedOut ? "timeout" : aborted() ? "aborted" : "network", error);

    let streaming = false;
    try {
      const body =
        request.body === undefined || request.body instanceof Uint8Array
          ? request.body
          : toReadableStream(request.body, (error) => {
              sourceFailed = true;
              sourceError = error;
            });
      const response = await fetch(request.url, {
        method: request.method,
        headers: request.headers.map(([name, value]): [string, string] => [name, value]),
        ...(body === undefined ? {} : body instanceof Uint8Array ? { body } : { body, duplex: "half" as const }),
        redirect: "manual",
        signal: controller.signal,
      });
      const reader = options.stream === true && response.ok ? response.body?.getReader() : undefined;
      if (reader !== undefined) {
        // The timeout covers the wait for the headers; the caller's signal still cancels the stream.
        if (timer !== undefined) clearTimeout(timer);
        streaming = true;
        const chunks = async function* (): AsyncGenerator<Uint8Array> {
          try {
            for (;;) {
              const { done, value } = await reader.read().catch((error: unknown) => {
                throw failure(error);
              });
              if (done) return;
              yield value;
            }
          } finally {
            cleanUp();
            reader.releaseLock();
            await response.body?.cancel().catch(() => undefined);
          }
        };
        return new HttpResponse(response.status, [...response.headers], chunks());
      }
      const bytes = new Uint8Array(await response.arrayBuffer());
      return new HttpResponse(response.status, [...response.headers], bytes);
    } catch (error: unknown) {
      throw failure(error);
    } finally {
      if (!streaming) cleanUp();
    }
  };
}
// @end
