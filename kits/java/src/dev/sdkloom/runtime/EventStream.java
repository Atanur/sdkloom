// sdkloom Java kit: reading a stream of server-sent events.
package dev.sdkloom.runtime;

import java.io.ByteArrayOutputStream;
import java.io.Closeable;
import java.io.IOException;
import java.io.InputStream;
import java.net.SocketTimeoutException;
import java.nio.charset.StandardCharsets;
import java.util.Iterator;
import java.util.List;
import java.util.NoSuchElementException;
import java.util.function.Supplier;

// @block       sse.parse
// @summary     Reads a text/event-stream response as it arrives: splits lines on CRLF, LF or CR (also across reads), collects event, data and id fields, dispatches on a blank line, drops an unfinished event at the end, and decodes each event's data (JSON for a typed stream, text for a string stream). Close it to stop early.
// @versions    >=8
// @source      [1] https://html.spec.whatwg.org/multipage/server-sent-events.html
// @quote       [1] "Event streams in this format must always be encoded as UTF-8."
// @quote       [1] "Once the end of the file is reached, any pending data must be discarded."
// @quote       [1] "If value starts with a U+0020 SPACE"
// @source      [2] https://docs.oracle.com/javase/8/docs/api/java/io/InputStream.html#read-byte:A-
// @quote       [2] "This method blocks until input data is available, end of file is detected, or an exception is thrown."
// @retrieved   2026-12-06
// @tests       tests/dev/sdkloom/runtime/EventStreamTest.java
// @requirement SDKL-SSE-001
public final class EventStream<T> implements Iterator<ServerSentEvent<T>>, Iterable<ServerSentEvent<T>>, Closeable {
    private static final int CR = '\r';
    private static final int LF = '\n';

    private Supplier<EventStream<T>> open;
    private EventStream<T> opened;
    private final InputStream input;
    private final Decoder<T> decode;
    private final byte[] chunk = new byte[8192];
    private final ByteArrayOutputStream line = new ByteArrayOutputStream();
    private boolean pendingCr;
    private boolean first = true;
    private boolean ended;
    private String type = "";
    private StringBuilder data;
    private String lastId = "";
    private ServerSentEvent<T> next;
    private int position;
    private int limit;

    /** Events read from the stream; decode reads each event's JSON data, or null to keep the data as text. */
    public EventStream(InputStream input, Decoder<T> decode) {
        this.input = input;
        this.decode = decode;
    }

    private EventStream(Supplier<EventStream<T>> open) {
        this.open = open;
        this.input = null;
        this.decode = null;
    }

    /** A stream whose request is sent when iteration starts. */
    public static <T> EventStream<T> lazy(Supplier<EventStream<T>> open) {
        return new EventStream<>(open);
    }

    /** Writes events in the event-stream format (mocks and tests); data that is not a string is written as JSON. */
    public static String encode(List<? extends ServerSentEvent<?>> events) {
        StringBuilder out = new StringBuilder();
        for (ServerSentEvent<?> event : events) {
            if (!"message".equals(event.event())) {
                out.append("event: ").append(event.event()).append('\n');
            }
            if (!event.id().isEmpty()) {
                out.append("id: ").append(event.id()).append('\n');
            }
            String text = event.data() instanceof String ? (String) event.data() : Json.write(event.data());
            for (String part : text.split("\r\n|\r|\n", -1)) {
                out.append("data: ").append(part).append('\n');
            }
            out.append('\n');
        }
        return out.toString();
    }

    private EventStream<T> source() {
        if (open != null) {
            opened = open.get();
            open = null;
        }
        return opened == null ? this : opened;
    }

    @Override
    public Iterator<ServerSentEvent<T>> iterator() {
        return this;
    }

    @Override
    public boolean hasNext() {
        EventStream<T> source = source();
        if (source != this) {
            return source.hasNext();
        }
        while (next == null && !ended) {
            readLine();
        }
        return next != null;
    }

    @Override
    public ServerSentEvent<T> next() {
        if (!hasNext()) {
            throw new NoSuchElementException();
        }
        EventStream<T> source = source();
        if (source != this) {
            return source.next();
        }
        ServerSentEvent<T> event = next;
        next = null;
        return event;
    }

    @Override
    public void close() {
        if (opened != null) {
            opened.close();
        }
        open = null;
        ended = true;
        if (input != null) {
            try {
                input.close();
            } catch (IOException ignored) {
                // Closing only stops reading; nothing is lost.
            }
        }
    }

    /** Reads up to the next line end, then handles the line; at the end of the stream an unfinished line is dropped. */
    private void readLine() {
        for (;;) {
            if (position == limit) {
                try {
                    limit = input.read(chunk);
                } catch (SocketTimeoutException error) {
                    close();
                    throw new TransportException("timeout", error);
                } catch (IOException error) {
                    close();
                    throw new TransportException("network", error);
                }
                position = 0;
                if (limit < 0) {
                    limit = 0;
                    close();
                    return;
                }
            }
            int value = chunk[position++] & 0xff;
            if (pendingCr) {
                pendingCr = false;
                if (value == LF) {
                    continue;
                }
            }
            if (value == CR || value == LF) {
                pendingCr = value == CR;
                handle(text());
                return;
            }
            line.write(value);
        }
    }

    private String text() {
        byte[] bytes = line.toByteArray();
        line.reset();
        int start = 0;
        if (first) {
            first = false;
            // One leading byte order mark is not part of the stream.
            if (bytes.length >= 3 && (bytes[0] & 0xff) == 0xEF && (bytes[1] & 0xff) == 0xBB && (bytes[2] & 0xff) == 0xBF) {
                start = 3;
            }
        }
        return new String(bytes, start, bytes.length - start, StandardCharsets.UTF_8);
    }

    private void handle(String text) {
        if (text.isEmpty()) {
            if (data == null) {
                type = "";
                return;
            }
            String value = data.length() > 0 && data.charAt(data.length() - 1) == '\n' ? data.substring(0, data.length() - 1) : data.toString();
            next = new ServerSentEvent<>(type.isEmpty() ? "message" : type, lastId, read(value));
            type = "";
            data = null;
            return;
        }
        if (text.startsWith(":")) {
            return;
        }
        int colon = text.indexOf(':');
        String field = colon < 0 ? text : text.substring(0, colon);
        String value = colon < 0 ? "" : text.substring(colon + 1);
        if (value.startsWith(" ")) {
            value = value.substring(1);
        }
        if ("event".equals(field)) {
            type = value;
        } else if ("data".equals(field)) {
            data = (data == null ? new StringBuilder() : data).append(value).append('\n');
        } else if ("id".equals(field) && value.indexOf('\0') < 0) {
            lastId = value;
        }
    }

    @SuppressWarnings("unchecked")
    private T read(String value) {
        if (decode == null) {
            return (T) value;
        }
        Object parsed;
        try {
            parsed = Json.parse(value);
        } catch (DecodeException error) {
            throw new DecodeException("$", "the event data is not JSON: " + error.getMessage());
        }
        return decode.decode(parsed, "$");
    }
}
// @end
