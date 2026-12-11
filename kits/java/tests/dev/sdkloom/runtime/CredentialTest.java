// @tests       src/dev/sdkloom/runtime/Credential.java
// @requirement SDKL-PIPE-001
// @requirement SDKL-PIPE-002
package dev.sdkloom.runtime;

import static dev.sdkloom.runtime.TestData.listOf;
import static dev.sdkloom.runtime.TestData.mapOf;
import static dev.sdkloom.runtime.Assert.assertEquals;
import static dev.sdkloom.runtime.Assert.assertNull;
import static dev.sdkloom.runtime.Assert.assertThrows;
import static dev.sdkloom.runtime.Assert.assertTrue;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicInteger;

public class CredentialTest {
    private final MockTransport transport = new MockTransport();
    private final FakeClock clock = new FakeClock();
    private static final OperationSpec OP = OperationSpec.builder("op", "GET", "/op").build();
    private static final OperationSpec PUBLIC = OperationSpec.builder("open", "GET", "/open").skip("auth").build();

    private ClientRuntime runtime(MiddlewareEntry... entries) {
        List<MiddlewareEntry> sdk = new ArrayList<>();
        for (MiddlewareEntry entry : entries) {
            sdk.add(entry);
        }
        return new ClientRuntime("https://api.test", transport, clock, sdk, mapOf(), listOf(), listOf(), 1000L);
    }

    private static MiddlewareEntry auth(String name, Object token) {
        Map<String, Object> config = new LinkedHashMap<>();
        config.put("token", token);
        return MiddlewareEntry.of(name, (request, next, ctx) -> next.call(request.withHeader("x-" + name, "Bearer " + ctx.config().get("token"))), config);
    }

    @Test
    public void callsTheProviderBeforeEveryRequestAndHandsTheMiddlewareText() {
        AtomicInteger calls = new AtomicInteger();
        transport.route("GET", "/op").replyJson(204, null);
        ClientRuntime runtime = runtime(auth("auth", (Credential) () -> "t" + calls.incrementAndGet()));

        runtime.call(OP, new HashMap<String, Object>());
        runtime.call(OP, new HashMap<String, Object>());

        assertEquals("Bearer t1", transport.calls().get(0).header("x-auth"));
        assertEquals("Bearer t2", transport.calls().get(1).header("x-auth"));
    }

    @Test
    public void textIsAStaticCredentialAndNullStaysNull() throws Exception {
        assertEquals("abc", Credential.of("abc").get());
        assertNull(Credential.of(null));
        assertEquals("[REDACTED]", Credential.of("abc").toString());
    }

    @Test
    public void aProviderFailureNamesTheMiddlewareAndFieldButNotTheSecret() {
        transport.route("GET", "/op").replyJson(204, null);
        ClientRuntime runtime = runtime(auth("auth", (Credential) () -> {
            throw new Exception("vault said sk_live_SECRET");
        }));

        CredentialException error = assertThrows(CredentialException.class, () -> runtime.call(OP, new HashMap<String, Object>()));

        assertTrue(error.getMessage().contains("auth.token"));
        assertTrue(!error.getMessage().contains("sk_live_SECRET"));
        assertEquals(0, transport.calls().size());
    }

    @Test
    public void anOperationSkipsTheSdkWideMiddlewareItNames() {
        transport.route("GET", "/op").replyJson(204, null);
        transport.route("GET", "/open").replyJson(204, null);
        ClientRuntime runtime = runtime(auth("auth", Credential.of("x")), auth("other", Credential.of("y")));

        runtime.call(OP, new HashMap<String, Object>());
        runtime.call(PUBLIC, new HashMap<String, Object>());

        assertEquals("Bearer x", transport.calls().get(0).header("x-auth"));
        assertEquals("Bearer y", transport.calls().get(0).header("x-other"));
        assertNull(transport.calls().get(1).header("x-auth"));
        assertEquals("Bearer y", transport.calls().get(1).header("x-other"));
    }

    @Test
    public void setIfAbsentStoresOnceUntilTheEntryExpires() {
        State state = new State(clock);

        assertTrue(state.setIfAbsent("lease", "a", 100));
        assertTrue(!state.setIfAbsent("lease", "b", 100));
        assertEquals("a", state.get("lease"));
        clock.advance(100);
        assertTrue(state.setIfAbsent("lease", "c"));
        assertEquals("c", state.get("lease"));
    }

    @Test
    public void deleteIfRemovesOnlyTheExpectedText() {
        State state = new State(clock);
        state.set("token", "t1");

        state.deleteIf("token", "other");
        assertEquals("t1", state.get("token"));
        state.set("n", 1);
        state.deleteIf("n", "1");
        assertEquals(1, state.get("n"));
        state.deleteIf("token", "t1");
        assertNull(state.get("token"));
    }

    @Test
    public void onlyOneConcurrentCallerWinsTheLease() throws InterruptedException {
        State state = new State(clock);
        AtomicInteger winners = new AtomicInteger();
        List<Thread> threads = new ArrayList<>();
        for (int i = 0; i < 8; i++) {
            Thread thread = new Thread(() -> {
                if (state.setIfAbsent("lease", "x")) {
                    winners.incrementAndGet();
                }
            });
            threads.add(thread);
            thread.start();
        }
        for (Thread thread : threads) {
            thread.join();
        }
        assertEquals(1, winners.get());
    }
}
