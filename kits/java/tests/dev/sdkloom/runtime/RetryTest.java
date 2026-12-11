// @requirement SDKL-RETRY-001
// @requirement SDKL-RETRY-002
// @requirement SDKL-RETRY-003
// @requirement SDKL-ERR-004
// @requirement SDKL-CALL-001
// @requirement SDKL-LIFE-001
// @requirement SDKL-LIFE-002
package dev.sdkloom.runtime;

import static dev.sdkloom.runtime.Assert.assertEquals;
import static dev.sdkloom.runtime.Assert.assertNull;
import static dev.sdkloom.runtime.Assert.assertThrows;
import static dev.sdkloom.runtime.Assert.assertTrue;
import static dev.sdkloom.runtime.ScriptedTransport.reply;
import static dev.sdkloom.runtime.TestData.listOf;
import static dev.sdkloom.runtime.TestData.mapOf;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.OptionalLong;

public class RetryTest {
    private static final OperationSpec GET = OperationSpec.builder("getThing", "GET", "/thing").build();
    private static final OperationSpec POST = OperationSpec.builder("makeThing", "POST", "/thing").build();
    // 2015-10-21T07:28:00Z
    private static final long DATE_EPOCH_MS = 1445412480000L;
    private static final String DATE = "Wed, 21 Oct 2015 07:28:00 GMT";

    private final FakeClock clock = new FakeClock();
    private final List<String> events = new ArrayList<>();

    private static RetryPolicy policy(int retries) {
        return RetryPolicy.builder().maxRetries(retries).initialDelayMs(10).jitter(false).build();
    }

    private ClientRuntime client(Transport transport, RetryPolicy retry, Clock useClock, List<MiddlewareEntry> middleware) {
        return new ClientRuntime("https://api.test", transport, useClock, middleware, TestData.<String, MiddlewareEntry>mapOf(), listOf(),
            listOf((name, fields) -> events.add(name)), 1000L, SdkInfo.UNKNOWN, null, new ArrayList<String>(), null, retry, 5, false);
    }

    private ClientRuntime client(Transport transport, RetryPolicy retry) {
        return client(transport, retry, clock, new ArrayList<MiddlewareEntry>());
    }

    private static Map<String, Object> noArgs() {
        return new HashMap<>();
    }

    private static CallOptions key(String value) {
        return CallOptions.builder().idempotencyKey(value).build();
    }

    @Test
    public void defaultsTurnRetriesOff() {
        RetryPolicy defaults = RetryPolicy.defaults();

        assertEquals(0, defaults.maxRetries());
        assertEquals(500L, defaults.initialDelayMs());
        assertEquals(30000L, defaults.maxDelayMs());
        assertTrue(defaults.jitter());
        assertTrue(!defaults.retryNonIdempotent());
        assertEquals("Idempotency-Key", defaults.idempotencyHeader());
        assertTrue(!defaults.autoIdempotencyKey());
    }

    @Test
    public void aPolicyIsImmutableAndChangesThroughWithers() {
        RetryPolicy base = RetryPolicy.defaults();
        RetryPolicy changed = base.withMaxRetries(3).withJitter(false).withAutoIdempotencyKey(true);

        assertEquals(0, base.maxRetries());
        assertEquals(3, changed.maxRetries());
        assertTrue(!changed.jitter());
        assertTrue(changed.autoIdempotencyKey());
        assertThrows(ArgumentException.class, () -> RetryPolicy.retries(-1));
    }

    @Test
    public void retriesAreOffByDefault() {
        ScriptedTransport transport = new ScriptedTransport(reply(503));

        ApiException error = assertThrows(ApiException.class, () -> client(transport, RetryPolicy.defaults()).call(GET, noArgs()));

        assertEquals(503, error.status());
        assertEquals(1, transport.requests().size());
        assertTrue(clock.sleeps().isEmpty());
    }

    @Test
    public void aGetIsRetriedAndTheDelayDoubles() {
        ScriptedTransport transport = new ScriptedTransport(reply(503), reply(500), reply(200));

        client(transport, policy(3)).call(GET, noArgs());

        assertEquals(3, transport.requests().size());
        assertEquals(Arrays.asList(10L, 20L), clock.sleeps());
        assertEquals(Arrays.asList("request.start", "request.retry", "request.retry", "request.end"), events);
    }

    @Test
    public void givesUpAfterMaxRetriesWithTheLastResponse() {
        ScriptedTransport transport = new ScriptedTransport(reply(503));

        ApiException error = assertThrows(ApiException.class, () -> client(transport, policy(2)).call(GET, noArgs()));

        assertEquals(503, error.status());
        assertEquals(3, transport.requests().size());
    }

    @Test
    public void aClientErrorIsNotRetried() {
        ScriptedTransport transport = new ScriptedTransport(reply(404));

        assertThrows(ApiException.class, () -> client(transport, policy(3)).call(GET, noArgs()));

        assertEquals(1, transport.requests().size());
    }

    @Test
    public void a408IsRetryable() {
        ScriptedTransport transport = new ScriptedTransport(reply(408), reply(200));

        client(transport, policy(1)).call(GET, noArgs());

        assertEquals(2, transport.requests().size());
        assertTrue(new ApiException(408, null, reply(408)).retryable());
        assertTrue(new ApiException(429, null, reply(429)).retryable());
        assertTrue(new ApiException(599, null, reply(599)).retryable());
        assertTrue(!new ApiException(404, null, reply(404)).retryable());
        assertTrue(!new ApiException(600, null, reply(600)).retryable());
    }

    @Test
    public void backoffIsCappedAndJitterKeepsHalfToFull() {
        RetryPolicy capped = RetryPolicy.builder().initialDelayMs(500).maxDelayMs(1500).jitter(false).build();
        RetryPolicy jittered = capped.withJitter(true);

        assertEquals(500L, Retries.backoff(capped, 1, 0.0));
        assertEquals(1000L, Retries.backoff(capped, 2, 0.0));
        assertEquals(1500L, Retries.backoff(capped, 3, 0.0));
        assertEquals(1500L, Retries.backoff(capped, 200, 0.0));
        assertEquals(250L, Retries.backoff(jittered, 1, 0.0));
        assertEquals(499L, Retries.backoff(jittered, 1, 0.999));
    }

    @Test
    public void retryAfterInSecondsReplacesTheBackoff() {
        ScriptedTransport transport = new ScriptedTransport(reply(429, "Retry-After", "2"), reply(200));

        client(transport, policy(1)).call(GET, noArgs());

        assertEquals(Arrays.asList(2000L), clock.sleeps());
    }

    @Test
    public void retryAfterIsCappedAtMaxDelay() {
        ScriptedTransport transport = new ScriptedTransport(reply(503, "retry-after", "120"), reply(200));

        client(transport, policy(1).withMaxDelayMs(5000)).call(GET, noArgs());

        assertEquals(Arrays.asList(5000L), clock.sleeps());
    }

    @Test
    public void retryAfterAnHttpDateIsComparedWithTheClientsClock() {
        FakeClock dated = new FakeClock(DATE_EPOCH_MS - 3000);
        ScriptedTransport transport = new ScriptedTransport(reply(503, "Retry-After", DATE), reply(200));

        client(transport, policy(1), dated, new ArrayList<MiddlewareEntry>()).call(GET, noArgs());

        assertEquals(Arrays.asList(3000L), dated.sleeps());
    }

    @Test
    public void retryAfterADateInThePastWaitsNotAtAll() {
        FakeClock dated = new FakeClock(DATE_EPOCH_MS + 60000);
        ScriptedTransport transport = new ScriptedTransport(reply(503, "Retry-After", DATE), reply(200));

        client(transport, policy(1), dated, new ArrayList<MiddlewareEntry>()).call(GET, noArgs());

        assertEquals(Arrays.asList(0L), dated.sleeps());
    }

    @Test
    public void anUnreadableRetryAfterIsIgnored() {
        ScriptedTransport transport = new ScriptedTransport(reply(503, "Retry-After", "soon"), reply(200));

        client(transport, policy(1)).call(GET, noArgs());

        assertEquals(Arrays.asList(10L), clock.sleeps());
        assertNull(Retries.retryAfterMs("-5", 0));
        assertEquals(Long.valueOf(0L), Retries.retryAfterMs(" 0 ", 0));
    }

    @Test
    public void aPostWithoutAKeyIsNotRetried() {
        ScriptedTransport transport = new ScriptedTransport(reply(503), reply(200));

        assertThrows(ApiException.class, () -> client(transport, policy(3)).call(POST, noArgs()));

        assertEquals(1, transport.requests().size());
    }

    @Test
    public void aPostWithTheCallsKeyIsRetriedWithTheSameKey() {
        ScriptedTransport transport = new ScriptedTransport(reply(503), reply(200));

        client(transport, policy(3)).call(POST, noArgs(), null, key("k-1"));

        assertEquals(2, transport.requests().size());
        assertEquals("k-1", transport.requests().get(0).header("idempotency-key"));
        assertEquals("k-1", transport.requests().get(1).header("Idempotency-Key"));
    }

    @Test
    public void theKeyIsSentInThePoliciesHeader() {
        ScriptedTransport transport = new ScriptedTransport(reply(200));

        client(transport, policy(1).withIdempotencyHeader("X-Once")).call(POST, noArgs(), null, key("k-2"));

        assertEquals("k-2", transport.requests().get(0).header("x-once"));
        assertNull(transport.requests().get(0).header("idempotency-key"));
    }

    @Test
    public void retryNonIdempotentRepeatsAPostWithoutAKey() {
        ScriptedTransport transport = new ScriptedTransport(reply(503), reply(200));

        client(transport, policy(3).withRetryNonIdempotent(true)).call(POST, noArgs());

        assertEquals(2, transport.requests().size());
    }

    @Test
    public void anAutomaticKeyIsTheSameOnEveryAttempt() {
        ScriptedTransport transport = new ScriptedTransport(reply(503), reply(503), reply(200));

        client(transport, policy(3).withAutoIdempotencyKey(true)).call(POST, noArgs());

        String first = transport.requests().get(0).header("idempotency-key");
        assertEquals(3, transport.requests().size());
        assertTrue(first != null && first.matches("[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}"), "not a UUID v4: " + first);
        assertEquals(first, transport.requests().get(1).header("idempotency-key"));
        assertEquals(first, transport.requests().get(2).header("idempotency-key"));
    }

    @Test
    public void anAutomaticKeyDoesNotReplaceTheCallsKeyOrReachAGet() {
        ScriptedTransport transport = new ScriptedTransport(reply(200));
        ClientRuntime runtime = client(transport, policy(1).withAutoIdempotencyKey(true));

        runtime.call(POST, noArgs(), null, key("mine"));
        runtime.call(GET, noArgs());

        assertEquals("mine", transport.requests().get(0).header("idempotency-key"));
        assertNull(transport.requests().get(1).header("idempotency-key"));
    }

    @Test
    public void networkAndTimeoutErrorsAreRetriedButACancellationIsNot() {
        TransportException network = new TransportException("network", null);
        TransportException timeout = new TransportException("timeout", null);
        TransportException cancelled = TransportException.cancelled(null);
        assertTrue(network.retryable() && timeout.retryable() && !cancelled.retryable());

        ScriptedTransport flaky = new ScriptedTransport(network, timeout, reply(200));
        client(flaky, policy(2)).call(GET, noArgs());
        assertEquals(3, flaky.requests().size());

        ScriptedTransport stopped = new ScriptedTransport(cancelled, reply(200));
        TransportException error = assertThrows(TransportException.class, () -> client(stopped, policy(2)).call(GET, noArgs()));
        assertEquals("cancelled", error.reason());
        assertEquals(1, stopped.requests().size());
    }

    @Test
    public void aTransportErrorEndsTheCallAfterMaxRetries() {
        ScriptedTransport transport = new ScriptedTransport(new TransportException("network", null));

        TransportException error = assertThrows(TransportException.class, () -> client(transport, policy(1)).call(GET, noArgs()));

        assertEquals("network", error.reason());
        assertEquals(2, transport.requests().size());
    }

    @Test
    public void theCallsPolicyReplacesTheClients() {
        ScriptedTransport transport = new ScriptedTransport(reply(503), reply(200));
        ClientRuntime runtime = client(transport, policy(0));

        runtime.call(GET, noArgs(), null, CallOptions.builder().retry(policy(1)).build());

        assertEquals(2, transport.requests().size());
    }

    @Test
    public void callHeadersAndTimeoutReachTheRequestAndTheMiddleware() {
        List<OptionalLong> seen = new ArrayList<>();
        Middleware spy = (request, next, ctx) -> {
            seen.add(ctx.timeoutMs());
            return next.call(request);
        };
        ScriptedTransport transport = new ScriptedTransport(reply(200));
        ClientRuntime runtime = client(transport, policy(0), clock, listOf(MiddlewareEntry.of("spy", spy)));

        runtime.call(GET, noArgs());
        runtime.call(GET, noArgs(), null, CallOptions.builder().timeoutMs(250L).header("X-Trace", "t-1").build());

        assertEquals(OptionalLong.of(1000L), seen.get(0));
        assertEquals(OptionalLong.of(250L), seen.get(1));
        assertEquals("t-1", transport.requests().get(1).header("x-trace"));
        assertNull(transport.requests().get(0).header("x-trace"));
    }

    @Test
    public void middlewareRunsOncePerCallNotPerAttempt() {
        int[] runs = {0};
        Middleware count = (request, next, ctx) -> {
            runs[0]++;
            return next.call(request);
        };
        ScriptedTransport transport = new ScriptedTransport(reply(503), reply(503), reply(200));

        client(transport, policy(3), clock, listOf(MiddlewareEntry.of("count", count))).call(GET, noArgs());

        assertEquals(1, runs[0]);
        assertEquals(3, transport.requests().size());
    }

    @Test
    public void aCancelledCallSendsNothing() {
        Cancellation token = new Cancellation();
        token.cancel();
        ScriptedTransport transport = new ScriptedTransport(reply(200));

        TransportException error = assertThrows(TransportException.class,
            () -> client(transport, policy(1)).call(GET, noArgs(), null, CallOptions.builder().cancellation(token).build()));

        assertEquals("cancelled", error.reason());
        assertTrue(transport.requests().isEmpty());
        assertEquals(Arrays.asList("request.start", "request.error"), events);
    }

    @Test
    public void cancellingDuringTheWaitStopsTheCall() {
        Cancellation token = new Cancellation();
        Clock cancelling = new Clock() {
            @Override
            public long now() {
                return 0;
            }

            @Override
            public void sleep(long ms) {
                token.cancel();
            }
        };
        ScriptedTransport transport = new ScriptedTransport(reply(503), reply(200));

        TransportException error = assertThrows(TransportException.class,
            () -> client(transport, policy(3), cancelling, new ArrayList<MiddlewareEntry>()).call(GET, noArgs(), null, CallOptions.builder().cancellation(token).build()));

        assertEquals("cancelled", error.reason());
        assertEquals(1, transport.requests().size());
    }

    @Test
    public void cancellingFromAnotherThreadCutsARealWaitShort() throws Exception {
        Cancellation token = new Cancellation();
        ScriptedTransport transport = new ScriptedTransport(reply(503), reply(200));
        RetryPolicy slow = RetryPolicy.builder().maxRetries(2).initialDelayMs(30000).jitter(false).build();
        Thread canceller = new Thread(() -> {
            try {
                Thread.sleep(100);
            } catch (InterruptedException ignored) {
                return;
            }
            token.cancel();
        });
        long start = System.nanoTime();
        canceller.start();

        TransportException error = assertThrows(TransportException.class,
            () -> client(transport, slow, Clock.system(), new ArrayList<MiddlewareEntry>()).call(GET, noArgs(), null, CallOptions.builder().cancellation(token).build()));
        canceller.join();

        assertEquals("cancelled", error.reason());
        assertTrue((System.nanoTime() - start) / 1_000_000L < 10000L, "the wait was not cut short");
        assertTrue(!Thread.currentThread().isInterrupted(), "the interrupt flag leaked");
    }

    @Test
    public void anInterruptedSleepIsACancellationNotANetworkError() {
        Thread.currentThread().interrupt();

        TransportException error = assertThrows(TransportException.class, () -> Clock.system().sleep(1000));

        assertEquals("cancelled", error.reason());
        assertTrue(Thread.interrupted(), "the interrupt flag was lost");
    }

    @Test
    public void aCancelledWaitEndsLongRunningPolling() {
        Cancellation token = new Cancellation();
        token.cancel();

        TransportException error = assertThrows(TransportException.class,
            () -> Waits.until("a", (String current) -> current, (String current) -> false, clock, 10L, 1000L, token));

        assertEquals("cancelled", error.reason());
    }

    @Test
    public void closeReleasesOnlyATransportTheClientBuilt() {
        ScriptedTransport built = new ScriptedTransport(reply(200));
        ScriptedTransport given = new ScriptedTransport(reply(200));

        new ClientRuntime("https://api.test", built, clock, listOf(), mapOf(), listOf(), listOf(), 1000L, SdkInfo.UNKNOWN, null, new ArrayList<String>(), null, null, 5, true).close();
        client(given, null).close();

        assertTrue(built.closed());
        assertTrue(!given.closed());
    }
}
