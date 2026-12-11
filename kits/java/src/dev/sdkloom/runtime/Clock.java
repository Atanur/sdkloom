// sdkloom Java kit: time as middleware sees it.
package dev.sdkloom.runtime;

// @block       context.clock
// @summary     Milliseconds for measuring and waiting; tests swap in a FakeClock so retries and expiries run instantly.
// @versions    >=8
// @source      [1] https://docs.oracle.com/en/java/javase/11/docs/api/java.base/java/util/concurrent/ConcurrentHashMap.html
// @quote       [1] "A hash table supporting full concurrency of retrievals and high expected concurrency for updates."
// @source      [2] https://docs.oracle.com/en/java/javase/11/docs/api/java.base/java/lang/System.html#nanoTime()
// @quote       [2] "This method can only be used to measure elapsed time and is not related to any other notion of system or wall-clock time."
// @retrieved   2026-12-05
// @tests       tests/dev/sdkloom/runtime/ClientTest.java
// @requirement SDKL-PIPE-002
// @requirement SDKL-LIFE-002
public interface Clock {
    long now();

    /** Waits ms milliseconds; an interrupted wait fails with a TransportException whose reason is "cancelled", the thread's interrupt flag set again. */
    void sleep(long ms);

    /** Wall-clock time in milliseconds since 1970-01-01T00:00:00Z, to compare with an HTTP-date such as a Retry-After. A FakeClock reads its own time as this. */
    default long epochMs() {
        return System.currentTimeMillis();
    }

    /** A monotonic clock backed by System.nanoTime. */
    static Clock system() {
        return new Clock() {
            @Override
            public long now() {
                return System.nanoTime() / 1_000_000L;
            }

            @Override
            public void sleep(long ms) {
                try {
                    Thread.sleep(ms);
                } catch (InterruptedException error) {
                    Thread.currentThread().interrupt();
                    throw TransportException.cancelled(error);
                }
            }
        };
    }
}
// @end
