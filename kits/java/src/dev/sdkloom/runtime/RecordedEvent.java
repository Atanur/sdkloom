// sdkloom Java kit: an event recorded by a mock client.
package dev.sdkloom.runtime;

import java.util.Map;

// @block       testing.recorded_event
// @summary     An event a mock client recorded: its name and fields.
// @versions    >=11
// @source      [1] https://docs.oracle.com/en/java/javase/11/docs/api/java.base/java/util/concurrent/ConcurrentHashMap.html
// @quote       [1] "A hash table supporting full concurrency of retrievals and high expected concurrency for updates."
// @retrieved   2026-12-05
// @tests       tests/dev/sdkloom/runtime/TestingTest.java
// @requirement SDKL-MOCK-002
public final class RecordedEvent {
    private final String name;
    private final Map<String, Object> fields;

    public RecordedEvent(String name, Map<String, Object> fields) {
        this.name = name;
        this.fields = fields;
    }

    public String name() {
        return name;
    }

    public Map<String, Object> fields() {
        return fields;
    }

    @Override
    public String toString() {
        return name + " " + fields;
    }
}
// @end
