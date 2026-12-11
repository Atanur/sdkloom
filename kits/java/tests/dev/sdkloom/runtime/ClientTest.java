// @requirement SDKL-ERR-001
// @requirement SDKL-VERSION-001
// @requirement SDKL-PIPE-001
// @requirement SDKL-PIPE-002
// @requirement SDKL-HTTP-007
// @requirement SDKL-HTTP-008
// @requirement SDKL-HTTP-009
// @requirement SDKL-HTTP-010
// @requirement SDKL-HTTP-013
// @requirement SDKL-HTTP-014
package dev.sdkloom.runtime;

import static dev.sdkloom.runtime.TestData.entry;
import static dev.sdkloom.runtime.TestData.mapOf;
import static dev.sdkloom.runtime.TestData.listOf;
import static dev.sdkloom.runtime.Assert.assertEquals;
import static dev.sdkloom.runtime.Assert.assertNull;
import static dev.sdkloom.runtime.Assert.assertThrows;
import static dev.sdkloom.runtime.Assert.assertTrue;

import java.io.ByteArrayInputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicInteger;

public class ClientTest {
    private final MockTransport transport = new MockTransport();
    private final FakeClock clock = new FakeClock();
    private final List<String> events = new ArrayList<>();

    private static final OperationSpec GET_ITEM = OperationSpec.builder("getItem", "GET", "/items/{id}")
        .param("id", "path")
        .param("expand", "query")
        .param("x-trace", "header")
        .result("json")
        .decode(Decode.mapOf(Decode.STRING))
        .error(404, (status, body, response) -> new ApiException(status, body, response, "NotFound"))
        .build();

    private ClientRuntime runtime(List<MiddlewareEntry> middleware, Map<String, MiddlewareEntry> registry, List<MiddlewareEntry> user) {
        return new ClientRuntime("https://api.test/v1", transport, clock, middleware, registry, user,
            listOf((name, fields) -> events.add(name)), 1000L);
    }

    private ClientRuntime runtime() {
        return runtime(listOf(), mapOf(), listOf());
    }

    private static Map<String, Object> args(Object... pairs) {
        Map<String, Object> result = new HashMap<>();
        for (int i = 0; i < pairs.length; i += 2) {
            result.put((String) pairs[i], pairs[i + 1]);
        }
        return result;
    }

    @Test
    public void middlewareLearnsWhichSdkItRunsIn() {
        List<SdkInfo> seen = new ArrayList<>();
        Middleware spy = (request, next, ctx) -> {
            seen.add(ctx.sdk());
            return next.call(request);
        };
        OperationSpec spec = OperationSpec.builder("op", "GET", "/op").build();
        transport.route("GET", "/v1/op").replyJson(204, null);

        new ClientRuntime("https://api.test/v1", transport, clock, listOf(MiddlewareEntry.of("spy", spy)), mapOf(), listOf(), listOf(), 1000L,
            new SdkInfo("payments", "1.2.3", "java")).call(spec, args());
        runtime(listOf(MiddlewareEntry.of("spy", spy)), mapOf(), listOf()).call(spec, args());

        assertEquals("payments 1.2.3 java", seen.get(0).name() + " " + seen.get(0).version() + " " + seen.get(0).language());
        assertEquals(" java", seen.get(1).name() + seen.get(1).version() + " " + seen.get(1).language());
    }

    @Test
    public void buildsTheRequestAndDecodesTheResult() {
        transport.route("GET", "/v1/items/{id}").replyJson(200, mapOf("name", "a"));

        RawResult<Map<String, String>> result = runtime().call(GET_ITEM, args("id", "a 1", "expand", listOf("x", "y"), "x-trace", "t1"));

        assertEquals(mapOf("name", "a"), result.data());
        HttpRequest sent = transport.calls().get(0);
        assertEquals("https://api.test/v1/items/a%201?expand=x&expand=y", sent.url());
        assertEquals("t1", sent.header("x-trace"));
        assertEquals("application/json", sent.header("accept"));
    }

    @Test
    public void sendsAJsonBody() {
        OperationSpec spec = OperationSpec.builder("create", "POST", "/items").body("json").build();
        transport.route("POST", "/v1/items").replyJson(201, null);

        runtime().call(spec, args("body", mapOf("name", "ş")));

        HttpRequest sent = transport.calls().get(0);
        assertEquals("{\"name\":\"ş\"}", new String(sent.body(), StandardCharsets.UTF_8));
        assertEquals("application/json", sent.header("content-type"));
    }

    @Test
    public void mapsStatusesToErrors() {
        transport.route("GET", "/v1/items/{id}").replyJson(404, mapOf("message", "no"));
        transport.route("GET", "/v1/items/busy").replyJson(503, null);
        transport.route("GET", "/v1/items/teapot").replyText(418, "not json");

        ApiException notFound = assertThrows(ApiException.class, () -> runtime().call(GET_ITEM, args("id", "x")));
        assertEquals("NotFound", notFound.name());
        assertEquals(404, notFound.status());
        assertEquals(Json.parse("{\"message\":\"no\"}"), notFound.body());
        assertTrue(!notFound.retryable());

        ApiException busy = assertThrows(ApiException.class, () -> runtime().call(GET_ITEM, args("id", "busy")));
        assertEquals("ApiError", busy.name());
        assertTrue(busy.retryable());

        assertEquals("not json", assertThrows(ApiException.class, () -> runtime().call(GET_ITEM, args("id", "teapot"))).body());
    }

    @Test
    public void errorsCarryTheRequestId() {
        HttpResponse response = new HttpResponse(500, listOf(entry("X-Request-Id", "req_1")), new byte[0]);

        assertEquals("req_1", new ApiException(500, null, response).requestId());
        assertNull(new ApiException(500, null, null).requestId());
    }

    @Test
    public void aResultWithTheWrongShapeFailsWithItsPath() {
        transport.route("GET", "/v1/items/{id}").replyJson(200, mapOf("name", 1));

        DecodeException error = assertThrows(DecodeException.class, () -> runtime().call(GET_ITEM, args("id", "x")));

        assertEquals("$.name: expected a string, got number 1", error.getMessage());
    }

    @Test
    public void runsMiddlewareInOrderAroundTheTransport() {
        List<String> order = new ArrayList<>();
        Middleware tag = (request, next, ctx) -> {
            order.add((String) ctx.config().get("label"));
            return next.call(request.withHeader("x-order", String.join(",", order)));
        };
        OperationSpec spec = OperationSpec.builder("op", "GET", "/op").use("operation").build();
        transport.route("GET", "/v1/op").replyJson(200, null);

        runtime(listOf(MiddlewareEntry.of("sdk", tag, mapOf("label", "sdk"))),
                mapOf("operation", MiddlewareEntry.of("operation", tag, mapOf("label", "operation"))),
                listOf(MiddlewareEntry.of("user", tag, mapOf("label", "user"))))
            .call(spec, args());

        assertEquals("sdk,operation,user", transport.calls().get(0).header("x-order"));
    }

    @Test
    public void middlewareMayCallNextTwiceAndSeesTheOperation() {
        transport.route("GET", "/v1/items/{id}").replyJson(503, null).replyJson(200, mapOf("name", "ok"));
        Middleware retryOnce = (request, next, ctx) -> {
            HttpResponse first = next.call(request);
            if (first.status() != 503) {
                return first;
            }
            ctx.emit("retry", mapOf("operation", ctx.operation().name()));
            return next.call(request);
        };

        RawResult<Map<String, String>> result = runtime(listOf(MiddlewareEntry.of("retry", retryOnce)), mapOf(), listOf()).call(GET_ITEM, args("id", "x"));

        assertEquals("ok", result.data().get("name"));
        assertEquals(2, transport.calls().size());
        assertEquals(listOf("request.start", "retry", "request.retry", "request.end"), events);
    }

    @Test
    public void aMiddlewareMayAnswerWithoutCallingNext() {
        Middleware cached = (request, next, ctx) -> new HttpResponse(200, listOf(), "{\"name\":\"cached\"}".getBytes(StandardCharsets.UTF_8));

        RawResult<Map<String, String>> result = runtime(listOf(MiddlewareEntry.of("cache", cached)), mapOf(), listOf()).call(GET_ITEM, args("id", "x"));

        assertEquals("cached", result.data().get("name"));
        assertEquals(0, transport.calls().size());
    }

    @Test
    public void aThrowingListenerNeverBreaksTheCall() {
        List<String> seen = new ArrayList<>();
        Emitter emitter = new Emitter(listOf(
            (name, fields) -> {
                throw new IllegalStateException("boom");
            },
            (name, fields) -> seen.add(name + " " + fields.getOrDefault("error", ""))));

        emitter.emit("http.request", mapOf());

        assertEquals(listOf("http.request ", "sdkloom.listener_error boom"), seen);
    }

    @Test
    public void returnsBytesAndStreamsAndPassesStreamBodiesThrough() throws Exception {
        transport.route("GET", "/v1/file").replyBytes(200, new byte[] {1, 2});
        transport.route("POST", "/v1/upload").replyJson(204, null);
        OperationSpec bytes = OperationSpec.builder("file", "GET", "/file").result("bytes").build();
        OperationSpec stream = OperationSpec.builder("file", "GET", "/file").result("stream").build();
        OperationSpec upload = OperationSpec.builder("upload", "POST", "/upload").body("stream").build();

        assertEquals(new byte[] {1, 2}, runtime().<byte[]>call(bytes, args()).data());
        assertEquals(new byte[] {1, 2}, TestData.readAll(runtime().<InputStream>call(stream, args()).data()));
        runtime().call(upload, args("body", new ByteArrayInputStream(new byte[] {7})));
        assertEquals(new byte[] {7}, transport.calls().get(2).body());
        assertEquals("*/*", transport.calls().get(0).header("accept"));
    }

    @Test
    public void aStreamBodyIsNotResentEmptyByARetry() {
        transport.route("POST", "/v1/upload").replyJson(503, null);
        OperationSpec upload = OperationSpec.builder("upload", "POST", "/upload").body("stream").build();
        Middleware retryOnce = (request, next, ctx) -> {
            next.call(request);
            return next.call(request);
        };

        IllegalStateException error = assertThrows(IllegalStateException.class,
            () -> runtime(listOf(MiddlewareEntry.of("retry", retryOnce)), mapOf(), listOf()).call(upload, args("body", new ByteArrayInputStream(new byte[] {7}))));

        assertTrue(error.getMessage().contains("can be sent once"));
        assertEquals(1, transport.calls().size());
    }

    @Test
    public void stateEntriesExpireAfterTheirTimeToLive() {
        State state = new State(clock);
        state.set("token", "t", 100);
        state.set("forever", "f");

        clock.advance(99);
        assertEquals("t", state.get("token"));
        clock.advance(1);
        assertNull(state.get("token"));
        assertEquals("f", state.get("forever"));
        state.delete("forever");
        assertNull(state.get("forever"));
    }

    @Test
    public void stateIsSafeToShareBetweenThreads() throws InterruptedException {
        State state = new State(clock);
        AtomicInteger done = new AtomicInteger();
        List<Thread> threads = new ArrayList<>();
        for (int i = 0; i < 8; i++) {
            int id = i;
            Thread thread = new Thread(() -> {
                for (int j = 0; j < 500; j++) {
                    state.set("k" + id, j);
                    state.get("k" + id);
                }
                done.incrementAndGet();
            });
            threads.add(thread);
            thread.start();
        }
        for (Thread thread : threads) {
            thread.join();
        }
        assertEquals(8, done.get());
        assertEquals(499, state.get("k3"));
    }

    @Test
    public void theSystemClockReadsTimeAndSleeps() {
        Clock system = Clock.system();
        long start = system.now();
        system.sleep(5);
        assertTrue(system.now() - start >= 4, "the clock moved");
    }

    @Test
    public void anOperationNewerThanThePinnedApiVersionIsRefusedAndUnknownVersionsToo() {
        ClientRuntime.ApiVersion version = new ClientRuntime.ApiVersion("api-version", "2024-06-20", java.util.Arrays.asList("2024-06-20", "2025-01-01"));
        version.check("getOrder", "2024-06-20");
        version.check("getOrder", null);
        assertEquals("refundOrder needs API version 2025-01-01 or later; this client uses 2024-06-20",
            Assert.assertThrows(ArgumentException.class, () -> version.check("refundOrder", "2025-01-01")).getMessage());
        Assert.assertThrows(ArgumentException.class, () -> new ClientRuntime.ApiVersion("api-version", "1999", java.util.Arrays.asList("2024-06-20")).check("getOrder", null));
    }

    private HttpRequest send(OperationSpec spec, Map<String, Object> args) {
        transport.route(spec.method, "/v1" + spec.path).replyJson(204, null);
        runtime().call(spec, args);
        return transport.calls().get(transport.calls().size() - 1);
    }

    @Test
    public void aFormBodyIsSentUrlencodedWithTheWireNamesSorted() {
        HttpRequest sent = send(OperationSpec.builder("op", "POST", "/op").body("form").build(), args("body", mapOf("scope", listOf("a", "b"), "grant_type", "x y")));

        assertEquals("application/x-www-form-urlencoded", sent.header("content-type"));
        assertEquals("grant_type=x+y&scope=a&scope=b", new String(sent.body(), StandardCharsets.UTF_8));
    }

    @Test
    public void contentTypeAndAcceptReplaceTheDefaults() {
        HttpRequest json = send(OperationSpec.builder("op", "POST", "/op").body("json").contentType("application/merge-patch+json").accept("application/vnd.api+json").build(), args("body", mapOf("a", 1)));
        HttpRequest bytes = send(OperationSpec.builder("op2", "POST", "/op2").body("bytes").contentType("image/png").build(), args("body", new byte[] {1}));

        assertEquals("application/merge-patch+json", json.header("content-type"));
        assertEquals("application/vnd.api+json", json.header("accept"));
        assertEquals("image/png", bytes.header("content-type"));
    }

    @Test
    public void aTextResultAsksForItsMediaTypeAndIsTheBodyEvenWhenItLooksLikeJson() {
        transport.route("GET", "/v1/export").replyText(200, "{\"a\": 1}");
        OperationSpec spec = OperationSpec.builder("export", "GET", "/export").result("text").accept("text/csv").build();

        assertEquals("{\"a\": 1}", runtime().<String>call(spec, args()).data());
        assertEquals("text/csv", transport.calls().get(0).header("accept"));
        transport.route("GET", "/v1/empty").replyText(200, "");
        assertEquals("", runtime().<String>call(OperationSpec.builder("empty", "GET", "/empty").result("text").build(), args()).data());
    }

    @Test
    public void a204OrAnEmptyBodyIsNoResultWhenOptionalAndADecodeExceptionForARequiredJsonResult() {
        transport.route("GET", "/v1/none").replyJson(204, null);
        transport.route("GET", "/v1/some").replyJson(200, mapOf("a", "b"));
        OperationSpec optional = OperationSpec.builder("none", "GET", "/none").result("json").optional().build();
        OperationSpec present = OperationSpec.builder("some", "GET", "/some").result("json").optional().build();
        OperationSpec required = OperationSpec.builder("none", "GET", "/none").result("json").build();

        assertEquals(java.util.Optional.empty(), runtime().call(optional, args()).data());
        assertEquals(java.util.Optional.of(mapOf("a", "b")), runtime().call(present, args()).data());
        assertEquals("$: expected a JSON body, got none (status 204)", assertThrows(DecodeException.class, () -> runtime().call(required, args())).getMessage());
        assertNull(runtime().call(OperationSpec.builder("none", "GET", "/none").build(), args()).data());
    }

    @Test
    public void aTypedMultipartBodyIsCheckedBeforeTheRequestIsSent() {
        transport.route("POST", "/v1/up").replyJson(204, null);
        OperationSpec spec = OperationSpec.builder("up", "POST", "/up").body("multipart").part("file", true, false, "text/csv").build();

        assertThrows(ArgumentException.class, () -> runtime().call(spec, args("body", new MultipartForm())));
        assertEquals(0, transport.calls().size());
        runtime().call(spec, args("body", new MultipartForm().file("file", "a.csv", null, new byte[0])));
        assertTrue(new String(transport.calls().get(0).body(), StandardCharsets.UTF_8).contains("Content-Type: text/csv"));
    }
}
