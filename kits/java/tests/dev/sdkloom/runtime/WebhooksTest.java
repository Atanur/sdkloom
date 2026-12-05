// @requirement SDKL-HOOK-001
package dev.sdkloom.runtime;

import static dev.sdkloom.runtime.Assert.assertEquals;
import static dev.sdkloom.runtime.Assert.assertThrows;
import static dev.sdkloom.runtime.TestData.mapOf;

import java.nio.charset.StandardCharsets;
import java.util.Map;

public final class WebhooksTest {
    private static final Webhooks.Signature STANDARD = new Webhooks.Signature("webhook-signature", "base64", "v1,", " ", "{webhook-id}.{webhook-timestamp}.{body}", "webhook-timestamp", 300, "base64", "whsec_");
    private static final String SECRET = "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw";
    private static final byte[] BODY = "{\"test\": 2432232314}".getBytes(StandardCharsets.UTF_8);
    private static final Map<String, String> HEADERS = mapOf("Webhook-Id", "msg_p5jXN8AQM9LWM0D4loKWxJek", "webhook-timestamp", "1614265330", "webhook-signature", "v1,bad v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=");

    @Test
    public void verifiesTheStandardWebhooksExample() {
        Webhooks.verify(STANDARD, BODY, HEADERS, SECRET, 1614265330L);
        Webhooks.verify(STANDARD, BODY, HEADERS, SECRET, 1614265330L + 300);
    }

    @Test
    public void refusesChangesWrongSecretsOldTimestampsAndMissingHeaders() {
        byte[] changed = "{\"test\": 3432232314}".getBytes(StandardCharsets.UTF_8);
        assertEquals("no signature matches: the webhook was not signed with this secret, or was changed after signing",
            assertThrows(WebhookSignatureException.class, () -> Webhooks.verify(STANDARD, changed, HEADERS, SECRET, 1614265330L)).getMessage());
        assertThrows(WebhookSignatureException.class, () -> Webhooks.verify(STANDARD, BODY, HEADERS, "whsec_AAAA", 1614265330L));
        assertEquals("the webhook was signed at 1614265330, more than 300 s from now",
            assertThrows(WebhookSignatureException.class, () -> Webhooks.verify(STANDARD, BODY, HEADERS, SECRET, 1614265330L + 301)).getMessage());
        assertEquals("missing or invalid webhook-timestamp header",
            assertThrows(WebhookSignatureException.class, () -> Webhooks.verify(STANDARD, BODY, mapOf("webhook-signature", "v1,x"), SECRET, 1614265330L)).getMessage());
        assertEquals("WebhookSignatureError", new WebhookSignatureException("x").name());
    }

    @Test
    public void verifiesAHexSignatureOfTheBodyWithATextSecret() {
        Webhooks.Signature github = new Webhooks.Signature("x-hub-signature-256", "hex", "sha256=", null, "{body}", null, 0, "text", null);
        byte[] body = "{\"zen\":\"Design for failure.\"}".getBytes(StandardCharsets.UTF_8);
        String signature = "sha256=fb962995c1234ec94fb7a13c015a044d2d0ef7e076c0b619d419a8bf068cc218";

        Webhooks.verify(github, body, mapOf("x-hub-signature-256", signature), "It is a secret", 0L);
        assertThrows(WebhookSignatureException.class, () -> Webhooks.verify(github, body, mapOf("x-hub-signature-256", signature.replace("sha256=", "sha1=")), "It is a secret", 0L));
    }
}
