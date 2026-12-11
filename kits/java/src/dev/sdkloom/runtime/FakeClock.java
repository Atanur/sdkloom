// sdkloom Java kit: a clock for tests.
package dev.sdkloom.runtime;

// @block       testing.fake_clock
// @summary     A clock for tests that moves only when slept or advanced, so retries and expiries run instantly.
// @versions    >=8
// @source      [1] https://docs.oracle.com/en/java/javase/11/docs/api/java.base/java/lang/System.html#nanoTime()
// @quote       [1] "This method can only be used to measure elapsed time and is not related to any other notion of system or wall-clock time."
// @retrieved   2026-12-05
// @tests       tests/dev/sdkloom/runtime/TestingTest.java
// @requirement SDKL-MOCK-002
public final class FakeClock implements Clock {
    private long now;
    private final java.util.List<Long> sleeps = new java.util.ArrayList<>();

    public FakeClock(long start) {
        this.now = start;
    }

    public FakeClock() {
        this(0);
    }

    @Override
    public synchronized long now() {
        return now;
    }

    @Override
    public synchronized void sleep(long ms) {
        sleeps.add(ms);
        now += ms;
    }

    /** Wall-clock time: the fake time itself, so new FakeClock(epochMs) puts HTTP-dates in relation to it. */
    @Override
    public synchronized long epochMs() {
        return now;
    }

    /** The length of every sleep so far, in order. */
    public synchronized java.util.List<Long> sleeps() {
        return java.util.Collections.unmodifiableList(new java.util.ArrayList<>(sleeps));
    }

    public synchronized void advance(long ms) {
        now += ms;
    }
}
// @end
