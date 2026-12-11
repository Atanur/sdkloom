// sdkloom Java kit: waiting for a long-running operation.
package dev.sdkloom.runtime;

import java.util.function.Function;
import java.util.function.Predicate;

// @block       lro.wait
// @summary     Waits for a long-running operation: polls until the result says the work is done, sleeping on the client's clock between polls (a cancelled call stops the wait), and throws WaitTimeoutException when the next poll would come after the deadline.
// @versions    >=8
// @source      [1] https://www.rfc-editor.org/rfc/rfc9110#section-15.3.3
// @quote       [1] "The 202 (Accepted) status code indicates that the request has been accepted for processing, but the processing has not been completed."
// @retrieved   2026-12-06
// @tests       tests/dev/sdkloom/runtime/WaitsTest.java
// @requirement SDKL-WAIT-001
// @requirement SDKL-LIFE-002
public final class Waits {
    private Waits() {
    }

    /** The work did not finish within the wait's timeout; last() is the last result read. */
    public static final class WaitTimeoutException extends RuntimeException {
        private static final long serialVersionUID = 1L;
        private final transient Object last;

        public WaitTimeoutException(String message, Object last) {
            super(message);
            this.last = last;
        }

        public Object last() {
            return last;
        }

        /** The name the other languages use for this error. */
        public String name() {
            return "WaitTimeoutError";
        }
    }

    /** Polls until done(result); the first result comes from starting the work. */
    public static <R> R until(R first, Function<R, R> poll, Predicate<R> done, Clock clock, long intervalMs, long timeoutMs) {
        return until(first, poll, done, clock, intervalMs, timeoutMs, null);
    }

    /** As above; a cancelled token ends the wait with a TransportException whose reason is "cancelled", also during a sleep. */
    public static <R> R until(R first, Function<R, R> poll, Predicate<R> done, Clock clock, long intervalMs, long timeoutMs, Cancellation cancellation) {
        long deadline = clock.now() + timeoutMs;
        R current = first;
        while (!done.test(current)) {
            if (clock.now() + intervalMs > deadline) {
                throw new WaitTimeoutException("the work did not finish within " + timeoutMs + " ms", current);
            }
            Retries.sleep(clock, intervalMs, cancellation);
            current = poll.apply(current);
        }
        return current;
    }
}
// @end
