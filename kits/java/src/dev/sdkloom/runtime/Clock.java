// sdkloom Java kit: time as middleware sees it.
package dev.sdkloom.runtime;

// @block       context.clock
// @summary     Milliseconds for measuring and waiting; tests swap in a FakeClock so retries and expiries run instantly.
// @versions    >=11
// @source      [1] https://docs.oracle.com/en/java/javase/11/docs/api/java.base/java/util/concurrent/ConcurrentHashMap.html
// @quote       [1] "A hash table supporting full concurrency of retrievals and high expected concurrency for updates."
// @source      [2] https://docs.oracle.com/en/java/javase/11/docs/api/java.base/java/lang/System.html#nanoTime()
// @quote       [2] "This method can only be used to measure elapsed time and is not related to any other notion of system or wall-clock time."
// @retrieved   2026-12-05
// @tests       tests/dev/sdkloom/runtime/ClientTest.java
// @requirement SDKL-PIPE-002
public interface Clock {
    long now();

    void sleep(long ms);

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
                    throw new TransportException("network", error);
                }
            }
        };
    }
}
// @end
