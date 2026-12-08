// @requirement SDKL-OBS-001
// @requirement SDKL-OBS-002
// @requirement SDKL-OBS-003
// @requirement SDKL-ERR-002
package dev.sdkloom.runtime;

import static dev.sdkloom.runtime.Assert.assertEquals;
import static dev.sdkloom.runtime.Assert.assertNull;
import static dev.sdkloom.runtime.Assert.assertThrows;
import static dev.sdkloom.runtime.Assert.assertTrue;
import static dev.sdkloom.runtime.TestData.entry;
import static dev.sdkloom.runtime.TestData.listOf;
import static dev.sdkloom.runtime.TestData.mapOf;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

public final class ObserveTest {
    private static final String TRACE_ID = "0af7651916cd43dd8448eb211c80319c";
    private static final String SPAN_ID = "b7ad6b7169203331";
    private static final OperationSpec GET = OperationSpec.builder("getOrder", "GET", "/orders/{id}").param("id", "path").param("key", "query").result("json").build();

    private final FakeClock clock = new FakeClock();
    private final List<String> names = new ArrayList<>();
    private final List<Map<String, Object>> fields = new ArrayList<>();

    private static Map<String, Object> args(Object... pairs) {
        Map<String, Object> result = new HashMap<>();
        for (int i = 0; i < pairs.length; i += 2) {
            result.put((String) pairs[i], pairs[i + 1]);
        }
        return result;
    }

    private static HttpResponse respond(int status, String... headers) {
        List<Map.Entry<String, String>> list = new ArrayList<>();
        for (int i = 0; i < headers.length; i += 2) {
            list.add(entry(headers[i], headers[i + 1]));
        }
        return new HttpResponse(status, list, "{}".getBytes(java.nio.charset.StandardCharsets.UTF_8));
    }

    private ClientRuntime runtime(Transport transport, List<MiddlewareEntry> middleware, Observe.Tracer tracer) {
        EventListener listener = (name, values) -> {
            names.add(name);
            fields.add(values);
        };
        return new ClientRuntime("https://api.test/v1", transport, clock, middleware, mapOf(), listOf(), listOf(listener), 1000L, SdkInfo.UNKNOWN, null, new ArrayList<String>(), tracer);
    }

    private ClientRuntime runtime(Transport transport) {
        return runtime(transport, listOf(), null);
    }

    @Test
    public void aSuccessfulCallReportsStartAndEndWithRequestIdAndDuration() {
        clock.advance(100);
        runtime((request, options) -> {
            clock.advance(42);
            return respond(200, "X-Amzn-RequestId", "amz-1");
        }).call(GET, args("id", "o1", "key", "secret"));

        assertEquals(Arrays.asList("request.start", "request.end"), names);
        Map<String, Object> start = new java.util.LinkedHashMap<>();
        start.put("operation", "getOrder");
        start.put("method", "GET");
        start.put("path", "/orders/{id}");
        start.put("url", "https://api.test/v1/orders/o1");
        start.put("attempt", 1);
        assertEquals(start, fields.get(0));
        Map<String, Object> end = new java.util.LinkedHashMap<>(start);
        end.put("status", 200);
        end.put("requestId", "amz-1");
        end.put("durationMs", 42L);
        assertEquals(end, fields.get(1));
    }

    @Test
    public void aNon2xxResponseReportsRequestError() {
        ApiException error = assertThrows(ApiException.class, () -> runtime((request, options) -> respond(503, "request-id", "r-9")).call(GET, args("id", "o1")));

        assertEquals("ApiError: HTTP 503 (request id r-9)", error.getMessage());
        assertEquals(Arrays.asList("request.start", "request.error"), names);
        assertEquals(503, fields.get(1).get("status"));
        assertEquals("r-9", fields.get(1).get("requestId"));
        assertEquals("ApiError: HTTP 503 (request id r-9)", fields.get(1).get("error"));
    }

    @Test
    public void aTransportFailureReportsRequestErrorWithoutAStatus() {
        assertThrows(IllegalStateException.class, () -> runtime((request, options) -> {
            throw new IllegalStateException("socket closed");
        }).call(GET, args("id", "o1")));

        assertEquals(Arrays.asList("request.start", "request.error"), names);
        assertEquals("socket closed", fields.get(1).get("error"));
        assertTrue(!fields.get(1).containsKey("status"));
    }

    @Test
    public void everyFurtherAttemptReportsRequestRetryAndCtxSendIsNoAttempt() {
        int[] calls = {0};
        Transport transport = (request, options) -> {
            if (request.header("x-token") != null) {
                return respond(200);
            }
            calls[0]++;
            if (calls[0] == 1) {
                throw new IllegalStateException("reset");
            }
            return respond(calls[0] == 2 ? 500 : 200);
        };
        Middleware retry = (request, next, ctx) -> {
            ctx.send(request.withHeader("x-token", "1"));
            for (int attempt = 0; attempt < 3; attempt++) {
                try {
                    HttpResponse response = next.call(request);
                    if (response.status() < 500) {
                        return response;
                    }
                } catch (IllegalStateException error) {
                    // try again
                }
            }
            throw new IllegalStateException("gave up");
        };
        runtime(transport, listOf(MiddlewareEntry.of("retry", retry)), null).call(GET, args("id", "o1"));

        List<Map<String, Object>> retries = new ArrayList<>();
        for (int i = 0; i < names.size(); i++) {
            if ("request.retry".equals(names.get(i))) {
                retries.add(fields.get(i));
            }
        }
        assertEquals(2, retries.size());
        assertEquals(2, retries.get(0).get("attempt"));
        assertEquals("reset", retries.get(0).get("error"));
        assertEquals(3, retries.get(1).get("attempt"));
        assertEquals(500, retries.get(1).get("status"));
        assertEquals(3, fields.get(fields.size() - 1).get("attempt"));
    }

    @Test
    public void aListenerThatThrowsNeverBreaksTheCall() {
        List<String> seen = new ArrayList<>();
        EventListener broken = (name, values) -> {
            throw new IllegalStateException("boom");
        };
        EventListener good = (name, values) -> seen.add(name);
        new ClientRuntime("https://api.test/v1", (request, options) -> respond(200), clock, listOf(), mapOf(), listOf(), listOf(broken, good), 1000L).call(GET, args("id", "o1"));

        assertEquals(Arrays.asList("request.start", "sdkloom.listener_error", "request.end", "sdkloom.listener_error"), seen);
    }

    @Test
    public void everyListenerHearsEveryEventInOrder() {
        List<String> first = new ArrayList<>();
        List<String> second = new ArrayList<>();
        new ClientRuntime("https://api.test/v1", (request, options) -> respond(200), clock, listOf(), mapOf(), listOf(),
            listOf((name, values) -> first.add(name), (name, values) -> second.add(name)), 1000L).call(GET, args("id", "o1"));

        assertEquals(Arrays.asList("request.start", "request.end"), first);
        assertEquals(first, second);
    }

    private static final class RecordingTracer implements Observe.Tracer {
        final String traceparent;
        final boolean failStart;
        final boolean failEnd;
        final List<String> started = new ArrayList<>();
        final List<Map<String, Object>> attributes = new ArrayList<>();
        final List<Observe.SpanResult> ended = new ArrayList<>();

        RecordingTracer(String traceparent, boolean failStart, boolean failEnd) {
            this.traceparent = traceparent;
            this.failStart = failStart;
            this.failEnd = failEnd;
        }

        @Override
        public Observe.Span startSpan(String name, Map<String, Object> values) {
            if (failStart) {
                throw new IllegalStateException("no collector");
            }
            started.add(name);
            attributes.add(values);
            return new Observe.Span() {
                @Override
                public String traceparent() {
                    return traceparent;
                }

                @Override
                public void end(Observe.SpanResult result) {
                    if (failEnd) {
                        throw new IllegalStateException("end failed");
                    }
                    ended.add(result);
                }
            };
        }
    }

    @Test
    public void theSpanTraceparentIsSentAndTheSpanEndsWithTheResult() {
        List<String> sent = new ArrayList<>();
        RecordingTracer tracer = new RecordingTracer(Observe.formatTraceparent(TRACE_ID, SPAN_ID, true), false, false);
        runtime((request, options) -> {
            sent.add(request.header("traceparent"));
            return respond(200);
        }, listOf(), tracer).call(GET, args("id", "o1", "key", "secret"));

        assertEquals(Arrays.asList("00-" + TRACE_ID + "-" + SPAN_ID + "-01"), sent);
        assertEquals(Arrays.asList("GET /orders/{id}"), tracer.started);
        assertEquals("https://api.test/v1/orders/o1", tracer.attributes.get(0).get("url.full"));
        assertEquals("getOrder", tracer.attributes.get(0).get("sdkloom.operation"));
        Observe.SpanResult result = tracer.ended.get(0);
        assertEquals(200, result.status());
        assertEquals(1, result.attempts());
        assertNull(result.error());
    }

    @Test
    public void aFailedCallEndsTheSpanWithTheError() {
        RecordingTracer tracer = new RecordingTracer(null, false, false);
        assertThrows(ApiException.class, () -> runtime((request, options) -> respond(404, "x-request-id", "r1"), listOf(), tracer).call(GET, args("id", "o1")));

        Observe.SpanResult result = tracer.ended.get(0);
        assertEquals(404, result.status());
        assertEquals("r1", result.requestId());
        assertEquals("ApiError: HTTP 404 (request id r1)", result.error());
    }

    @Test
    public void aTraceparentTheCallerSetIsKeptAndATracerThatThrowsNeverBreaksTheCall() {
        List<String> sent = new ArrayList<>();
        String mine = "00-11111111111111111111111111111111-2222222222222222-00";
        Transport transport = (request, options) -> {
            sent.add(request.header("traceparent"));
            return respond(200);
        };
        Middleware own = (request, next, ctx) -> next.call(request.withHeader("traceparent", mine));
        runtime(transport, listOf(MiddlewareEntry.of("own", own)), new RecordingTracer(Observe.newTraceparent(), false, false)).call(GET, args("id", "o1"));
        assertEquals(Arrays.asList(mine), sent);

        runtime(transport, listOf(), new RecordingTracer(null, true, false)).call(GET, args("id", "o1"));
        runtime(transport, listOf(), new RecordingTracer(null, false, true)).call(GET, args("id", "o1"));
        List<Object> reported = new ArrayList<>();
        for (int i = 0; i < names.size(); i++) {
            if ("sdkloom.listener_error".equals(names.get(i))) {
                reported.add(fields.get(i).get("event") + ": " + fields.get(i).get("error"));
            }
        }
        assertEquals(Arrays.<Object>asList("tracer.startSpan: no collector", "tracer.end: end failed"), reported);
    }

    @Test
    public void traceparentIsFormattedAndParsedTheW3cWay() {
        assertEquals("00-" + TRACE_ID + "-" + SPAN_ID + "-00", Observe.formatTraceparent(TRACE_ID, SPAN_ID, false));
        Observe.Traceparent parsed = Observe.parseTraceparent("00-" + TRACE_ID + "-" + SPAN_ID + "-01");
        assertEquals(TRACE_ID, parsed.traceId());
        assertEquals(SPAN_ID, parsed.spanId());
        assertTrue(parsed.sampled());
        assertTrue(!Observe.parseTraceparent("00-" + TRACE_ID + "-" + SPAN_ID + "-00").sampled());
        assertTrue(Observe.parseTraceparent("01-" + TRACE_ID + "-" + SPAN_ID + "-01-extra") != null);
        String zeros32 = "00000000000000000000000000000000";
        for (String bad : new String[] {"", "garbage", "ff-" + TRACE_ID + "-" + SPAN_ID + "-01", "00-" + TRACE_ID + "-" + SPAN_ID + "-01-extra", "00-" + zeros32 + "-" + SPAN_ID + "-01",
            "00-" + TRACE_ID + "-0000000000000000-01", "00-" + TRACE_ID.toUpperCase() + "-" + SPAN_ID + "-01", "00-" + TRACE_ID.substring(2) + "-" + SPAN_ID + "-01", "00-" + TRACE_ID + "-" + SPAN_ID + "-1"}) {
            assertNull(Observe.parseTraceparent(bad));
        }
        assertTrue(assertThrows(IllegalArgumentException.class, () -> Observe.formatTraceparent("zz", SPAN_ID, true)).getMessage().contains("trace id"));
        assertTrue(assertThrows(IllegalArgumentException.class, () -> Observe.formatTraceparent(TRACE_ID, "0000000000000000", true)).getMessage().contains("span id"));
        assertEquals(32, Observe.newTraceId().length());
        assertEquals(16, Observe.newSpanId().length());
        assertTrue(!Observe.newTraceId().equals(Observe.newTraceId()));
        assertTrue(Observe.parseTraceparent(Observe.newTraceparent()) != null);
    }

    @Test
    public void urlsLoseTheirQueryAndFragmentAndLogListenerMapsLevels() {
        assertEquals("https://a.test/x", Observe.safeUrl("https://a.test/x?key=secret#top"));
        assertEquals("https://a.test/x", Observe.safeUrl("https://a.test/x#top?x"));
        assertEquals("https://a.test/x", Observe.safeUrl("https://a.test/x"));
        List<String> lines = new ArrayList<>();
        EventListener listener = Observe.logListener((level, name, values) -> lines.add(level + " " + name));
        for (String name : new String[] {"request.start", "request.retry", "request.error", "request.end"}) {
            listener.onEvent(name, mapOf());
        }
        assertEquals(Arrays.asList("info request.start", "warn request.retry", "error request.error", "info request.end"), lines);
    }

    @Test
    public void theRequestIdIsTheFirstOfTheThreeHeadersInAnyLetterCase() {
        assertEquals("a", Observe.requestIdOf(respond(500, "X-Amzn-RequestId", "c", "Request-Id", "b", "X-Request-ID", "a")));
        assertEquals("b", Observe.requestIdOf(respond(500, "X-Amzn-RequestId", "c", "Request-Id", "b")));
        assertEquals("c", Observe.requestIdOf(respond(500, "x-amzn-requestid", "c")));
        assertEquals("b", Observe.requestIdOf(respond(500, "x-request-id", "", "request-id", "b")));
        assertNull(Observe.requestIdOf(respond(500)));
        assertNull(Observe.requestIdOf(null));
        assertEquals("ApiError: HTTP 500", new ApiException(500, null, respond(500)).getMessage());
        assertEquals("NotFound: HTTP 404 (request id r1)", new ApiException(404, null, respond(404, "x-request-id", "r1"), "NotFound").getMessage());
    }
}
