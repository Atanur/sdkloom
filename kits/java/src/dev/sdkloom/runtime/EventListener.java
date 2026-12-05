// sdkloom Java kit: receives events emitted by middleware.
package dev.sdkloom.runtime;

import java.util.Map;

// @block       context.listener
// @summary     Receives named events with their fields; a listener that throws never breaks the call.
// @versions    >=11
// @source      [1] https://docs.oracle.com/en/java/javase/11/docs/api/java.base/java/util/concurrent/ConcurrentHashMap.html
// @quote       [1] "A hash table supporting full concurrency of retrievals and high expected concurrency for updates."
// @source      [2] https://docs.oracle.com/en/java/javase/11/docs/api/java.base/java/lang/System.html#nanoTime()
// @quote       [2] "This method can only be used to measure elapsed time and is not related to any other notion of system or wall-clock time."
// @retrieved   2026-12-05
// @tests       tests/dev/sdkloom/runtime/ClientTest.java
// @requirement SDKL-PIPE-002
@FunctionalInterface
public interface EventListener {
    void onEvent(String name, Map<String, Object> fields);
}
// @end
