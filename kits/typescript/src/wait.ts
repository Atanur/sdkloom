// sdkloom TypeScript kit: waiting for a long-running operation.

import type { Clock } from "./context.ts";

// @block       lro.wait
// @summary     Waits for a long-running operation: polls until the result says the work is done, sleeping on the client's clock between polls, and fails with WaitTimeoutError when the next poll would come after the deadline.
// @versions    >=18
// @source      [1] https://www.rfc-editor.org/rfc/rfc9110#section-15.3.3
// @quote       [1] "The 202 (Accepted) status code indicates that the request has been accepted for processing, but the processing has not been completed."
// @retrieved   2026-12-06
// @tests       tests/wait.test.ts
// @requirement SDKL-WAIT-001

/** The work did not finish within the wait's timeout; the last result read is kept. */
export class WaitTimeoutError extends Error {
  readonly last: unknown;

  constructor(message: string, last: unknown) {
    super(message);
    this.name = "WaitTimeoutError";
    this.last = last;
  }
}

/** Polls until done(result); the first result comes from starting the work. */
export async function waitUntil<R>(first: R, poll: (current: R) => Promise<R>, done: (current: R) => boolean, clock: Clock, intervalMs: number, timeoutMs: number): Promise<R> {
  const deadline = clock.now() + timeoutMs;
  let current = first;
  while (!done(current)) {
    if (clock.now() + intervalMs > deadline) throw new WaitTimeoutError(`the work did not finish within ${timeoutMs} ms`, current);
    await clock.sleep(intervalMs);
    current = await poll(current);
  }
  return current;
}
// @end
