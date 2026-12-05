// sdkloom Java kit: one server-sent event.
package dev.sdkloom.runtime;

import java.util.Objects;

// @block       sse.event
// @summary     One server-sent event: its type ("message" unless the server named one), the last event ID and its data.
// @versions    >=8
// @source      [1] https://html.spec.whatwg.org/multipage/server-sent-events.html
// @quote       [1] "Set the event type buffer to the field value."
// @retrieved   2026-12-06
// @tests       tests/dev/sdkloom/runtime/EventStreamTest.java
// @requirement SDKL-SSE-001
public final class ServerSentEvent<T> {
    private final String event;
    private final String id;
    private final T data;

    public ServerSentEvent(String event, String id, T data) {
        this.event = Objects.requireNonNull(event, "event");
        this.id = Objects.requireNonNull(id, "id");
        this.data = data;
    }

    /** The event type: "message" unless the server named one. */
    public String event() {
        return event;
    }

    /** The last event ID the server sent, or "" before it sent one. */
    public String id() {
        return id;
    }

    public T data() {
        return data;
    }

    @Override
    public boolean equals(Object other) {
        if (!(other instanceof ServerSentEvent)) {
            return false;
        }
        ServerSentEvent<?> that = (ServerSentEvent<?>) other;
        return event.equals(that.event) && id.equals(that.id) && Objects.equals(data, that.data);
    }

    @Override
    public int hashCode() {
        return Objects.hash(event, id, data);
    }

    @Override
    public String toString() {
        return "ServerSentEvent{event=" + event + ", id=" + id + ", data=" + data + "}";
    }
}
// @end
