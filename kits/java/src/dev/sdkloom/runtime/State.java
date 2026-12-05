// sdkloom Java kit: per-client storage for middleware.
package dev.sdkloom.runtime;

import java.util.concurrent.ConcurrentHashMap;

// @block       context.state
// @summary     Per-client storage shared by all calls, e.g. for a cached token, with optional expiry. Thread-safe.
// @versions    >=11
// @source      [1] https://docs.oracle.com/en/java/javase/11/docs/api/java.base/java/util/concurrent/ConcurrentHashMap.html
// @quote       [1] "A hash table supporting full concurrency of retrievals and high expected concurrency for updates."
// @source      [2] https://docs.oracle.com/en/java/javase/11/docs/api/java.base/java/lang/System.html#nanoTime()
// @quote       [2] "This method can only be used to measure elapsed time and is not related to any other notion of system or wall-clock time."
// @retrieved   2026-12-05
// @tests       tests/dev/sdkloom/runtime/ClientTest.java
// @requirement SDKL-PIPE-002
public final class State {
    private static final class Entry {
        final Object value;
        final Long expiresAt;

        Entry(Object value, Long expiresAt) {
            this.value = value;
            this.expiresAt = expiresAt;
        }
    }

    private final Clock clock;
    private final ConcurrentHashMap<String, Entry> entries = new ConcurrentHashMap<>();

    public State(Clock clock) {
        this.clock = clock;
    }

    public Object get(String key) {
        Entry entry = entries.get(key);
        if (entry == null) {
            return null;
        }
        if (entry.expiresAt != null && clock.now() >= entry.expiresAt) {
            entries.remove(key, entry);
            return null;
        }
        return entry.value;
    }

    public void set(String key, Object value) {
        entries.put(key, new Entry(value, null));
    }

    public void set(String key, Object value, long ttlMs) {
        entries.put(key, new Entry(value, clock.now() + ttlMs));
    }

    public void delete(String key) {
        entries.remove(key);
    }
}
// @end
