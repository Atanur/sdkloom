// @requirement SDKL-SSE-001
package dev.sdkloom.runtime;

import static dev.sdkloom.runtime.Assert.assertEquals;
import static dev.sdkloom.runtime.Assert.assertThrows;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Map;

public final class EventStreamTest {
    private static InputStream text(String value) {
        return new ByteArrayInputStream(value.getBytes(StandardCharsets.UTF_8));
    }

    private static <T> List<ServerSentEvent<T>> all(EventStream<T> events) {
        List<ServerSentEvent<T>> found = new ArrayList<>();
        events.forEach(found::add);
        return found;
    }

    /** Hands over the given pieces one read at a time, like a network stream. */
    private static InputStream pieces(byte[]... parts) {
        return new InputStream() {
            private int index;
            private int offset;

            @Override
            public int read() {
                throw new UnsupportedOperationException();
            }

            @Override
            public int read(byte[] buffer, int at, int length) {
                if (index == parts.length) {
                    return -1;
                }
                byte[] part = parts[index];
                int count = Math.min(length, part.length - offset);
                System.arraycopy(part, offset, buffer, at, count);
                offset += count;
                if (offset == part.length) {
                    index++;
                    offset = 0;
                }
                return count;
            }
        };
    }

    @Test
    public void parsesTypesMultiLineDataIdsThatCarryOverCommentsAndEveryLineEnding() {
        String stream = "\uFEFF: comment\r\nevent: created\r\ndata: {\"a\":1}\r\nid: 7\r\n\r\ndata:first\ndata: second\n\nretry: 10\rdata:  spaced\r\r";

        assertEquals(
            Arrays.asList(new ServerSentEvent<>("created", "7", "{\"a\":1}"), new ServerSentEvent<>("message", "7", "first\nsecond"), new ServerSentEvent<>("message", "7", " spaced")),
            all(new EventStream<String>(text(stream), null)));
    }

    @Test
    public void linesAndCharactersSplitAcrossReadsACrThenLfInTheNextReadAndAnUnfinishedEventAtTheEnd() {
        byte[] euro = "data: €\r\n\r\n".getBytes(StandardCharsets.UTF_8);
        InputStream input = pieces(Arrays.copyOfRange(euro, 0, 7), Arrays.copyOfRange(euro, 7, 10), Arrays.copyOfRange(euro, 10, euro.length), "data: dropped\n".getBytes(StandardCharsets.UTF_8));

        assertEquals(Arrays.asList(new ServerSentEvent<>("message", "", "€")), all(new EventStream<String>(input, null)));
    }

    @Test
    public void anEventWithNoDataIsNotDispatchedAndAFieldWithoutAColonHasAnEmptyValue() {
        assertEquals(
            Arrays.asList(new ServerSentEvent<>("message", "", ""), new ServerSentEvent<>("message", "", "x")),
            all(new EventStream<String>(text("event: ping\n\ndata\n\nid\ndata: x\n\n"), null)));
    }

    @Test
    public void yieldsAnEventBeforeTheStreamEnds() {
        InputStream input = new InputStream() {
            private final InputStream first = text("data: one\n\n");

            @Override
            public int read() {
                throw new UnsupportedOperationException();
            }

            @Override
            public int read(byte[] buffer, int at, int length) throws IOException {
                int count = first.read(buffer, at, length);
                if (count < 0) {
                    throw new IOException("read past the first event");
                }
                return count;
            }
        };
        EventStream<String> events = new EventStream<>(input, null);

        assertEquals("one", events.next().data());
        assertEquals("network", assertThrows(TransportException.class, events::hasNext).reason());
    }

    @Test
    public void decodesJsonDataFailsOnDataThatIsNotJsonAndOpensALazyStreamOnFirstUse() {
        Decoder<Long> amount = (value, path) -> Decode.integer(Decode.object(value, path).get("n"), path + ".n") * 10;
        int[] opened = {0};
        EventStream<Long> lazy = EventStream.lazy(() -> {
            opened[0]++;
            return new EventStream<>(text("data: {\"n\": 2}\n\n"), amount);
        });

        assertEquals(0, opened[0]);
        assertEquals(Arrays.asList(new ServerSentEvent<>("message", "", 20L)), all(lazy));
        assertEquals(1, opened[0]);
        DecodeException broken = assertThrows(DecodeException.class, () -> all(new EventStream<>(text("data: {nope\n\n"), (value, path) -> value)));
        assertEquals(true, broken.getMessage().startsWith("$: the event data is not JSON"));
    }

    @Test
    public void encodeWritesWhatTheParserReadsBack() {
        Map<String, Object> data = new java.util.LinkedHashMap<>();
        data.put("note", "two\nlines");
        List<ServerSentEvent<?>> events = Arrays.asList(new ServerSentEvent<>("created", "1", data), new ServerSentEvent<>("message", "", "first line\nsecond line"));

        assertEquals(
            Arrays.asList(new ServerSentEvent<>("created", "1", "{\"note\":\"two\\nlines\"}"), new ServerSentEvent<>("message", "1", "first line\nsecond line")),
            all(new EventStream<String>(text(EventStream.encode(events)), null)));
    }
}
