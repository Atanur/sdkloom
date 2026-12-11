// sdkloom TypeScript kit: errors.

import type { HttpResponse } from "./http.ts";

// @block       errors.api_error
// @summary     The error for a non-2xx response; carries status, decoded body and request id (x-request-id, request-id or x-amzn-requestid, also in its message), and marks 408, 429 and 5xx as retryable.
// @versions    >=18
// @source      [1] https://www.rfc-editor.org/rfc/rfc9110#section-15.5
// @quote       [1] "The 4xx (Client Error) class of status code indicates that the client seems to have erred."
// @source      [2] https://www.rfc-editor.org/rfc/rfc9110#section-15.6
// @quote       [2] "The 5xx (Server Error) class of status code indicates that the server is aware that it has erred or is incapable of performing the requested method."
// @retrieved   2026-12-05
// @tests       tests/client.test.ts
// @requirement SDKL-ERR-001
// @requirement SDKL-ERR-002
// @requirement SDKL-ERR-004
const REQUEST_TIMEOUT = 408;
const TOO_MANY_REQUESTS = 429;
const REQUEST_ID_HEADERS = ["x-request-id", "request-id", "x-amzn-requestid"] as const;

/** The request id a response carries: x-request-id, request-id or x-amzn-requestid (first found, any letter case). */
export function requestIdOf(response: HttpResponse): string | undefined {
  for (const name of REQUEST_ID_HEADERS) {
    const value = response.header(name);
    if (value !== undefined && value !== "") return value;
  }
  return undefined;
}

const FIRST_SERVER_ERROR = 500;

export class ApiError extends Error {
  readonly status: number;
  readonly body: unknown;
  readonly response: HttpResponse;
  readonly requestId: string | undefined;

  constructor(status: number, body: unknown, response: HttpResponse, name = "ApiError") {
    const requestId = requestIdOf(response);
    super(`${name}: HTTP ${status}${requestId === undefined ? "" : ` (request id ${requestId})`}`);
    this.name = name;
    this.status = status;
    this.body = body;
    this.response = response;
    this.requestId = requestId;
  }

  /** True for 408, 429 and 5xx: sending the same request again may succeed. */
  get retryable(): boolean {
    return this.status === REQUEST_TIMEOUT || this.status === TOO_MANY_REQUESTS || this.status >= FIRST_SERVER_ERROR;
  }
}

export type ErrorFactory = (status: number, body: unknown, response: HttpResponse) => ApiError;
// @end

// @block       errors.transport_error
// @summary     The error for a request that got no HTTP response: a network failure, a timeout or a cancellation; the first two are retryable, a cancellation never is.
// @versions    >=18
// @source      [1] https://developer.mozilla.org/en-US/docs/Web/API/Window/fetch
// @quote       [1] "The fetch() method of the Window interface starts the process of fetching a resource from the network, returning a promise that is fulfilled once the response is available."
// @source      [2] https://developer.mozilla.org/en-US/docs/Web/API/AbortController
// @quote       [2] "The AbortController interface represents a controller object that allows you to abort one or more Web requests as and when desired."
// @retrieved   2026-12-05
// @tests       tests/transport.test.ts
// @requirement SDKL-HTTP-004
// @requirement SDKL-ERR-004
export type TransportFailure = "network" | "timeout" | "aborted";

export class TransportError extends Error {
  readonly reason: TransportFailure;

  constructor(reason: TransportFailure, cause?: unknown) {
    super(`request failed: ${reason}`, { cause });
    this.name = "TransportError";
    this.reason = reason;
  }

  /** True for a network failure or a timeout: sending the same request again may succeed. A cancellation is final. */
  get retryable(): boolean {
    return this.reason !== "aborted";
  }
}
// @end
