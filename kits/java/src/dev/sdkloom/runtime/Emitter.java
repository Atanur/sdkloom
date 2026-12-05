// sdkloom Java kit: delivers events to listeners.
package dev.sdkloom.runtime;

import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

// @block       context.emitter
// @summary     Delivers events to every listener; a listener that throws is reported to the others as sdkloom.listener_error, never propagated.
// @versions    >=8
// @source      [1] https://docs.oracle.com/en/java/javase/11/docs/api/java.base/java/util/concurrent/ConcurrentHashMap.html
// @quote       [1] "A hash table supporting full concurrency of retrievals and high expected concurrency for updates."
// @source      [2] https://docs.oracle.com/en/java/javase/11/docs/api/java.base/java/lang/System.html#nanoTime()
// @quote       [2] "This method can only be used to measure elapsed time and is not related to any other notion of system or wall-clock time."
// @retrieved   2026-12-05
// @tests       tests/dev/sdkloom/runtime/ClientTest.java
// @requirement SDKL-PIPE-002
public final class Emitter {
    public static final String LISTENER_ERROR = "sdkloom.listener_error";
    private final List<EventListener> listeners;

    public Emitter(List<EventListener> listeners) {
        this.listeners = Collections.unmodifiableList(new ArrayList<>(listeners));
    }

    public void emit(String name, Map<String, Object> fields) {
        deliver(name, fields, null);
    }

    private void deliver(String name, Map<String, Object> fields, EventListener skip) {
        List<Object[]> failures = new ArrayList<>();
        for (EventListener listener : listeners) {
            if (listener == skip) {
                continue;
            }
            try {
                listener.onEvent(name, fields);
            } catch (RuntimeException error) {
                failures.add(new Object[] {listener, error});
            }
        }
        if (LISTENER_ERROR.equals(name)) {
            return;
        }
        for (Object[] failure : failures) {
            String message = String.valueOf(((RuntimeException) failure[1]).getMessage());
            Map<String, Object> report = new LinkedHashMap<>();
            report.put("event", name);
            report.put("error", message);
            deliver(LISTENER_ERROR, Collections.unmodifiableMap(report), (EventListener) failure[0]);
        }
    }
}
// @end
