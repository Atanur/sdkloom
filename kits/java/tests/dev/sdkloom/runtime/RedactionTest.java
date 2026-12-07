// @requirement SDKL-HTTP-001
// @requirement SDKL-HTTP-003
// @requirement SDKL-ERR-001
// @requirement SDKL-JSON-001
package dev.sdkloom.runtime;

import static dev.sdkloom.runtime.Assert.assertEquals;
import static dev.sdkloom.runtime.Assert.assertTrue;

import java.util.AbstractMap.SimpleImmutableEntry;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

public class RedactionTest {
    private static final String SENTINEL = "sk_live_SENTINEL_9f2c";

    private static List<Map.Entry<String, String>> credentials() {
        List<Map.Entry<String, String>> headers = new ArrayList<>();
        for (String name : new String[] {"Authorization", "COOKIE", "Set-Cookie", "Proxy-Authorization", "X-API-KEY"}) {
            headers.add(new SimpleImmutableEntry<>(name, SENTINEL));
        }
        headers.add(new SimpleImmutableEntry<>("Accept", "application/json"));
        return headers;
    }

    private static void assertHidden(String what, Object value) {
        String text = String.valueOf(value);
        assertTrue(!text.contains(SENTINEL), what + " leaks: " + text);
        assertTrue(text.contains("[REDACTED]"), what + " does not say it redacted: " + text);
        assertTrue(text.contains("application/json"), what + " lost a plain header: " + text);
    }

    @Test
    public void everyCredentialHeaderIsSensitiveWhateverItsCase() {
        for (String name : new String[] {"authorization", "COOKIE", "Set-Cookie", "proxy-AUTHORIZATION", "x-api-key"}) {
            assertTrue(Headers.isSensitive(name), name);
        }
        assertTrue(!Headers.isSensitive("Accept"), "Accept");
        List<Map.Entry<String, String>> two = new ArrayList<>();
        two.add(new SimpleImmutableEntry<>("Accept", "a"));
        two.add(new SimpleImmutableEntry<>("Authorization", SENTINEL));
        assertEquals("[Accept: a, Authorization: [REDACTED]]", Headers.describe(two));
    }

    @Test
    public void aRequestAndAResponseNeverShowCredentials() {
        HttpRequest request = new HttpRequest("GET", "https://a.test/x", credentials(), SENTINEL.getBytes());
        HttpResponse response = new HttpResponse(401, credentials(), SENTINEL.getBytes());

        assertHidden("request", request);
        assertHidden("response", response);
        assertEquals("Bearer " + SENTINEL, request.withHeader("authorization", "Bearer " + SENTINEL).header("Authorization"));
        assertTrue(response.toString().contains("21 bytes"), response.toString());
    }

    @Test
    public void anErrorNeverShowsTheCredentialsOfItsResponse() {
        ApiException error = new ApiException(401, null, new HttpResponse(401, credentials(), new byte[0]));

        assertTrue(!String.valueOf(error).contains(SENTINEL), String.valueOf(error));
        assertTrue(!String.valueOf(error.response()).contains(SENTINEL), String.valueOf(error.response()));
        assertEquals(SENTINEL, error.response().header("x-api-key"));
    }

    @Test
    public void aMiddlewareContextHidesItsConfiguration() {
        Map<String, Object> config = new LinkedHashMap<>();
        config.put("apiKey", SENTINEL);
        Context context = new Context(config, new OperationInfo("getVault", "GET", "/vaults"), null, null, null, null);

        assertEquals("Context{operation=getVault, config=[REDACTED]}", context.toString());
        assertEquals(SENTINEL, context.config().get("apiKey"));
    }

    @Test
    @SuppressWarnings("unchecked")
    public void redactedReplacesOnlyTheNamedKeysThatHoldAValue() {
        Map<String, Object> json = new LinkedHashMap<>();
        json.put("label", "main");
        json.put("token", SENTINEL);
        json.put("gone", null);
        Map<String, Object> shown = (Map<String, Object>) Json.redacted(json, "token", "gone", "absent");

        assertEquals("{\"label\":\"main\",\"token\":\"[REDACTED]\",\"gone\":null}", Json.write(shown));
        assertEquals(SENTINEL, json.get("token"));
    }
}
