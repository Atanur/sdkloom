// @requirement SDKL-HTTP-014
package dev.sdkloom.runtime;

import static dev.sdkloom.runtime.Assert.assertEquals;
import static dev.sdkloom.runtime.Assert.assertNull;
import static dev.sdkloom.runtime.Assert.assertThrows;
import static dev.sdkloom.runtime.ScriptedTransport.reply;
import static dev.sdkloom.runtime.TestData.listOf;
import static dev.sdkloom.runtime.TestData.mapOf;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

public class RedirectTest {
    private static final OperationSpec GET = OperationSpec.builder("getItem", "GET", "/items/a").build();
    private static final OperationSpec POST = OperationSpec.builder("makeItem", "POST", "/items").body("json").build();

    private final FakeClock clock = new FakeClock();
    private final List<String> events = new ArrayList<>();

    private ClientRuntime client(Transport transport, int maxRedirects, String baseUrl) {
        Middleware stamp = (request, next, ctx) -> next.call(request.withHeader("X-Stamp", "sdk").withHeader("Authorization", "Bearer t").withHeader("Cookie", "c=1").withHeader("Proxy-Authorization", "p"));
        return new ClientRuntime(baseUrl, transport, clock, listOf(MiddlewareEntry.of("stamp", stamp)), TestData.<String, MiddlewareEntry>mapOf(), listOf(),
            listOf((name, fields) -> events.add(name)), 1000L, SdkInfo.UNKNOWN, null, new ArrayList<String>(), null, RetryPolicy.defaults(), maxRedirects, false);
    }

    private ClientRuntime client(Transport transport) {
        return client(transport, 5, "https://api.test");
    }

    private static Map<String, Object> noArgs() {
        return new HashMap<>();
    }

    @Test
    public void aSameOriginRedirectIsFollowedAndKeepsTheHeaders() {
        ScriptedTransport transport = new ScriptedTransport(reply(302, "Location", "/items/b"), reply(200));

        client(transport).call(GET, noArgs());

        List<HttpRequest> sent = transport.requests();
        assertEquals("https://api.test/items/b", sent.get(1).url());
        assertEquals("sdk", sent.get(1).header("x-stamp"));
        assertEquals("Bearer t", sent.get(1).header("authorization"));
        assertEquals("c=1", sent.get(1).header("cookie"));
        assertEquals("GET", sent.get(1).method());
    }

    @Test
    public void aRedirectIsOneAttemptForTheObserver() {
        ScriptedTransport transport = new ScriptedTransport(reply(301, "Location", "/items/b"), reply(307, "Location", "/items/c"), reply(200));

        client(transport).call(GET, noArgs());

        assertEquals(3, transport.requests().size());
        assertEquals(java.util.Arrays.asList("request.start", "request.end"), events);
    }

    @Test
    public void aCrossOriginRedirectDropsTheCredentialsForGoodAndTheOthersStay() {
        ScriptedTransport transport = new ScriptedTransport(
            reply(302, "Location", "https://cdn.test/x"), reply(302, "Location", "https://api.test/back"), reply(200));

        client(transport).call(GET, noArgs());

        List<HttpRequest> sent = transport.requests();
        assertEquals("Bearer t", sent.get(0).header("authorization"));
        for (int hop = 1; hop <= 2; hop++) {
            assertNull(sent.get(hop).header("Authorization"));
            assertNull(sent.get(hop).header("cookie"));
            assertNull(sent.get(hop).header("PROXY-AUTHORIZATION"));
            assertEquals("sdk", sent.get(hop).header("x-stamp"));
        }
        assertEquals("https://api.test/back", sent.get(2).url());
    }

    @Test
    public void aDifferentPortIsAnotherOriginAndTheDefaultPortIsTheSame() {
        ScriptedTransport other = new ScriptedTransport(reply(302, "Location", "https://API.test:8443/x"), reply(200));
        client(other).call(GET, noArgs());
        assertNull(other.requests().get(1).header("authorization"));

        ScriptedTransport same = new ScriptedTransport(reply(302, "Location", "https://API.test:443/x"), reply(200));
        client(same).call(GET, noArgs());
        assertEquals("Bearer t", same.requests().get(1).header("authorization"));
    }

    @Test
    public void httpsIsNeverRedirectedToHttp() {
        ScriptedTransport transport = new ScriptedTransport(reply(302, "Location", "http://api.test/items/b"), reply(200));

        ApiException error = assertThrows(ApiException.class, () -> client(transport).call(GET, noArgs()));

        assertEquals(302, error.status());
        assertEquals(1, transport.requests().size());
    }

    @Test
    public void httpMayRedirectToHttps() {
        ScriptedTransport transport = new ScriptedTransport(reply(302, "Location", "https://api.test/items/b"), reply(200));

        client(transport, 5, "http://api.test").call(GET, noArgs());

        assertEquals(2, transport.requests().size());
    }

    @Test
    public void a303TurnsAPostIntoABodylessGet() {
        ScriptedTransport transport = new ScriptedTransport(reply(303, "Location", "/done"), reply(200));

        client(transport).call(POST, mapOf("body", mapOf("a", 1)));

        HttpRequest first = transport.requests().get(0);
        HttpRequest second = transport.requests().get(1);
        assertEquals("POST", first.method());
        assertEquals("{\"a\":1}", new String(first.body(), StandardCharsets.UTF_8));
        assertEquals("GET", second.method());
        assertNull(second.body());
        assertNull(second.header("content-type"));
        assertNull(second.header("content-length"));
    }

    @Test
    public void a302AfterAPostIsAGet() {
        ScriptedTransport transport = new ScriptedTransport(reply(302, "Location", "/done"), reply(200));

        client(transport).call(POST, mapOf("body", mapOf("a", 1)));

        assertEquals("GET", transport.requests().get(1).method());
    }

    @Test
    public void a307KeepsTheMethodAndTheBody() {
        ScriptedTransport transport = new ScriptedTransport(reply(307, "Location", "/moved"), reply(308, "Location", "/moved-again"), reply(200));

        client(transport).call(POST, mapOf("body", mapOf("a", 1)));

        for (int hop = 1; hop <= 2; hop++) {
            HttpRequest next = transport.requests().get(hop);
            assertEquals("POST", next.method());
            assertEquals("{\"a\":1}", new String(next.body(), StandardCharsets.UTF_8));
            assertEquals("application/json", next.header("content-type"));
        }
    }

    @Test
    public void theLimitEndsWithTheLastRedirectAsAnError() {
        ScriptedTransport transport = new ScriptedTransport(reply(302, "Location", "/loop"));

        ApiException error = assertThrows(ApiException.class, () -> client(transport, 3, "https://api.test").call(GET, noArgs()));

        assertEquals(302, error.status());
        assertEquals(4, transport.requests().size());
    }

    @Test
    public void zeroTurnsFollowingOff() {
        ScriptedTransport transport = new ScriptedTransport(reply(302, "Location", "/items/b"), reply(200));

        ApiException error = assertThrows(ApiException.class, () -> client(transport, 0, "https://api.test").call(GET, noArgs()));

        assertEquals(302, error.status());
        assertEquals(1, transport.requests().size());
    }

    @Test
    public void aRedirectWithoutALocationOrOfAnotherStatusIsReturned() {
        ScriptedTransport noLocation = new ScriptedTransport(reply(302), reply(200));
        assertThrows(ApiException.class, () -> client(noLocation).call(GET, noArgs()));
        assertEquals(1, noLocation.requests().size());

        ScriptedTransport notModified = new ScriptedTransport(reply(304, "Location", "/x"), reply(200));
        assertThrows(ApiException.class, () -> client(notModified).call(GET, noArgs()));
        assertEquals(1, notModified.requests().size());
    }

    @Test
    public void aRetryStartsAgainFromTheOriginalRequest() {
        ScriptedTransport transport = new ScriptedTransport(reply(302, "Location", "https://cdn.test/x"), reply(503), reply(200));
        ClientRuntime runtime = new ClientRuntime("https://api.test", transport, clock, listOf(), TestData.<String, MiddlewareEntry>mapOf(), listOf(), listOf(), 1000L, SdkInfo.UNKNOWN, null,
            new ArrayList<String>(), null, RetryPolicy.builder().maxRetries(1).initialDelayMs(1).jitter(false).build(), 5, false);

        runtime.call(GET, noArgs());

        assertEquals("https://api.test/items/a", transport.requests().get(2).url());
    }

    @Test
    public void locationsResolveLikeRfc3986() {
        assertEquals("https://h.test/a/c", Redirects.resolve("https://h.test/a/b", "c"));
        assertEquals("https://h.test/c", Redirects.resolve("https://h.test/a/b", "../c"));
        assertEquals("https://h.test/x?y=1", Redirects.resolve("https://h.test/a/b?z=2", "/x?y=1"));
        assertEquals("https://h.test/a/b?y=1", Redirects.resolve("https://h.test/a/b?z=2", "?y=1"));
        assertEquals("https://h.test/a", Redirects.resolve("https://h.test", "a"));
        assertEquals("https://o.test/p", Redirects.resolve("https://h.test/a", "//o.test/p#frag"));
        assertEquals("http://o.test/p", Redirects.resolve("https://h.test/a", "http://o.test/p"));
        assertNull(Redirects.resolve("https://h.test/a", "http://bad host/"));
    }
}
