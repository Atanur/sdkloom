// sdkloom TypeScript kit: the middleware pipeline.

import type { HttpRequest, HttpResponse } from "./http.ts";

// @block       pipeline.run
// @summary     Runs handlers in order around a final step; each handler may call next zero or more times.
// @versions    >=18
// @source      [1] https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Statements/async_function
// @quote       [1] "The await keyword is permitted within the function body, enabling asynchronous, promise-based behavior to be written in a cleaner style and avoiding the need to explicitly configure promise chains."
// @retrieved   2026-12-05
// @tests       tests/client.test.ts
// @requirement SDKL-PIPE-001
export type Next = (request: HttpRequest) => Promise<HttpResponse>;
export type Handler = (request: HttpRequest, next: Next) => Promise<HttpResponse>;

export function runPipeline(handlers: readonly Handler[], request: HttpRequest, last: Next): Promise<HttpResponse> {
  const step =
    (index: number): Next =>
    (current) => {
      const handler = handlers[index];
      return handler === undefined ? last(current) : handler(current, step(index + 1));
    };
  return step(0)(request);
}
// @end
