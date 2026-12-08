// @requirement SDKL-MOCK-001
// @requirement SDKL-MOCK-002
package dev.sdkloom.runtime;

import static dev.sdkloom.runtime.TestData.mapOf;
import static dev.sdkloom.runtime.TestData.listOf;
import static dev.sdkloom.runtime.Assert.assertEquals;
import static dev.sdkloom.runtime.Assert.assertThrows;
import static dev.sdkloom.runtime.Assert.assertTrue;

import java.io.ByteArrayOutputStream;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import java.util.function.Function;

public class TestingTest {
    private final MockTransport transport = new MockTransport();

    private HttpResponse send(String method, String url) {
        return transport.send(new HttpRequest(method, url), new SendOptions(null));
    }

    @Test
    public void failsARequestNoRouteAnswers() {
        AssertionError error = assertThrows(AssertionError.class, () -> send("GET", "https://a.test/x"));

        assertEquals("no mock for GET /x", error.getMessage());
    }

    @Test
    public void routesMatchPathTemplatesAndRecordCalls() {
        MockRoute route = transport.route("GET", "/orders/{id}").replyJson(200, mapOf("id", "1"));

        assertEquals(200, send("GET", "https://a.test/orders/1?x=1").status());
        assertThrows(AssertionError.class, () -> send("GET", "https://a.test/orders/1/items"));
        assertThrows(AssertionError.class, () -> send("POST", "https://a.test/orders/1"));
        assertEquals(1, route.calls().size());
        assertEquals(3, transport.calls().size());
    }

    @Test
    public void answersComeInOrderAndTheLastRepeats() {
        transport.route("GET", "/x").replyJson(503, null).replyJson(200, null);

        assertEquals(503, send("GET", "https://a.test/x").status());
        assertEquals(200, send("GET", "https://a.test/x").status());
        assertEquals(200, send("GET", "https://a.test/x").status());
    }

    @Test
    public void aRouteWithAnswersBeatsALaterOneWithout() {
        transport.route("GET", "/users/me").replyJson(200, null);
        MockRoute byId = transport.route("GET", "/users/{id}");

        assertEquals(200, send("GET", "https://a.test/users/me").status());
        assertThrows(AssertionError.class, () -> send("GET", "https://a.test/users/7"));
        byId.replyJson(204, null);
        assertEquals(204, send("GET", "https://a.test/users/me").status());
    }

    @Test
    public void aRouteWithoutAnswersFailsClearly() {
        transport.route("GET", "/orders/{id}");

        assertEquals("mock for GET /orders/{id} has no answer", assertThrows(AssertionError.class, () -> send("GET", "https://a.test/orders/1")).getMessage());
    }

    @Test
    public void operationMocksValidateFailRaiseAndRecord() {
        OperationMock mock = new OperationMock("getOrder", transport.route("GET", "/orders/{id}"), Decode.mapOf(Decode.STRING));

        assertThrows(DecodeException.class, () -> mock.returns(mapOf("id", 1)));
        mock.fails(404, mapOf("message", "no")).then().raises(new TransportException("timeout", null)).then().returns(mapOf("id", "1"));

        assertEquals(404, send("GET", "https://a.test/orders/1").status());
        assertThrows(TransportException.class, () -> send("GET", "https://a.test/orders/1"));
        assertEquals("{\"id\":\"1\"}", send("GET", "https://a.test/orders/1").text());
        assertEquals(3, mock.calls().size());
        assertEquals("getOrder", mock.name());
    }

    @Test
    public void anEncoderTurnsValuesIntoTheirWireFormBeforeTheyAreCheckedAndSent() {
        Function<Object, Object> addTag = (value) -> value instanceof Map ? mapOf("kind", "leaf", "value", ((Map<?, ?>) value).get("value")) : value;
        OperationMock mock = new OperationMock("getShape", transport.route("GET", "/shape"), Decode.mapOf(Decode.STRING), addTag);

        mock.returns(mapOf("value", "v"));

        assertEquals(Json.parse("{\"kind\":\"leaf\",\"value\":\"v\"}"), send("GET", "https://a.test/shape").json());
        mock.when((request) -> true).returns(mapOf("value", "w"));
        assertEquals(Json.parse("{\"kind\":\"leaf\",\"value\":\"w\"}"), send("GET", "https://a.test/shape").json());
    }

    @Test
    public void whenAnswersOnlyMatchingRequests() {
        OperationMock mock = new OperationMock("getOrder", transport.route("GET", "/orders/{id}"), null);
        mock.returns(mapOf("who", "anyone"));
        mock.when((request) -> request.url().endsWith("/vip")).returns(mapOf("who", "vip"));

        assertEquals("{\"who\":\"vip\"}", send("GET", "https://a.test/orders/vip").text());
        assertEquals("{\"who\":\"anyone\"}", send("GET", "https://a.test/orders/1").text());
    }

    @Test
    public void bytesAreReturnedAsTheBody() {
        new OperationMock("download", transport.route("GET", "/file"), null).returns(new byte[] {9});

        assertEquals(new byte[] {9}, send("GET", "https://a.test/file").body());
    }

    @Test
    public void theFakeClockMovesOnlyWhenSleptOrAdvanced() {
        FakeClock clock = new FakeClock(10);
        clock.sleep(5);
        clock.advance(5);

        assertEquals(20L, clock.now());
        assertEquals("retry {a=1}", new RecordedEvent("retry", mapOf("a", 1)).toString());
    }

    /** Used by theRunnerReportsPassesAndFailures. */
    public static class Sample {
        @Test
        public void passes() {
        }

        @Test
        public void fails() {
            assertEquals(1, 2);
        }
    }

    @Test
    public void theRunnerReportsPassesAndFailures() throws java.io.UnsupportedEncodingException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();

        int failures = TestRunner.run(listOf(Sample.class), new PrintStream(out, true, "UTF-8"));

        assertEquals(1, failures);
        String text = out.toString("UTF-8");
        assertTrue(text.contains("FAIL Sample.fails: java.lang.AssertionError: expected 1 but got 2"), text);
        assertTrue(text.contains("ok Sample.passes"), text);
        assertTrue(text.endsWith("Ran 2 tests\nFAILED (failures=1)\n"), text);
    }

    @Test
    public void aReservedPlaceholderSpansSegmentsInUrlsAndRoutes() {
        transport.route("GET", "/files/{+path}/meta").replyJson(200, mapOf("ok", true));
        assertEquals(200, send("GET", "https://a.test/files/a/b/meta").status());
        assertThrows(AssertionError.class, () -> send("GET", "https://a.test/files/meta"));
        assertEquals("https://a.test/files/docs/a%20b/%C3%A7.txt", Urls.build("https://a.test", "/files/{+path}", mapOf("path", "docs/a b/\u00e7.txt"), TestData.<java.util.Map.Entry<String, ?>>listOf()));
        assertThrows(ArgumentException.class, () -> Urls.build("https://a.test", "/files/{+path}", mapOf("path", "docs/../secret"), TestData.<java.util.Map.Entry<String, ?>>listOf()));
    }

    @Test
    public void aTextMockAnswersTheTextAsTextAndNullAsAnEmptySuccess() {
        new OperationMock("export", transport.route("GET", "/export"), null).returnsText("id,name\r\n");
        new OperationMock("latest", transport.route("GET", "/latest"), null).returns(null);

        assertEquals("id,name\r\n", send("GET", "https://a.test/export").text());
        assertEquals(0, send("GET", "https://a.test/latest").body().length);
    }
}
