// @requirement SDKL-HOOK-001
package dev.sdkloom.runtime;

import static dev.sdkloom.runtime.Assert.assertEquals;
import static dev.sdkloom.runtime.Assert.assertThrows;
import static dev.sdkloom.runtime.TestData.mapOf;

import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.Collections;
import java.util.Map;

public final class WebhooksTest {
    private static final Webhooks.Signature STANDARD = new Webhooks.Signature(null, "webhook-signature", "base64", "v1,", " ", null, null, "{webhook-id}.{webhook-timestamp}.{body}", "webhook-timestamp", null, 300, "base64", "whsec_");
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
        Webhooks.Signature github = new Webhooks.Signature(null, "x-hub-signature-256", "hex", "sha256=", null, null, null, "{body}", null, null, 0, "text", null);
        byte[] body = "{\"zen\":\"Design for failure.\"}".getBytes(StandardCharsets.UTF_8);
        String signature = "sha256=fb962995c1234ec94fb7a13c015a044d2d0ef7e076c0b619d419a8bf068cc218";

        Webhooks.verify(github, body, mapOf("x-hub-signature-256", signature), "It is a secret", 0L);
        assertThrows(WebhookSignatureException.class, () -> Webhooks.verify(github, body, mapOf("x-hub-signature-256", signature.replace("sha256=", "sha1=")), "It is a secret", 0L));
    }

    private static final Webhooks.Signature STRIPE = new Webhooks.Signature(null, "stripe-signature", "hex", null, null, ",", "v1", "{@t}.{body}", null, "t", 300, "text", null);
    private static final byte[] STRIPE_BODY = "{\"id\":\"evt_1\"}".getBytes(StandardCharsets.UTF_8);
    private static final String LIVE = "t=1700000000,v1=8f7e473b20336a334b618226f0319d0ee3554cf629ab56844465b4530910ce21";
    private static final String PREVIOUS = "t=1700000000,v1=05ef06fe3c42008abd51f061b6d4ba9978c831cf95e5e8988bc3209c62793cc0";
    private static final String NO_MATCH = "no signature matches: the webhook was not signed with this secret, or was changed after signing";

    private static String refused(Webhooks.Signature signature, byte[] body, Map<String, String> headers, String secret, long now) {
        return assertThrows(WebhookSignatureException.class, () -> Webhooks.verify(signature, body, headers, secret, now)).getMessage();
    }

    @Test
    public void readsACompositeHeaderWithAnyV1SignatureAndIgnoresOtherVersions() {
        String[] headers = {LIVE, LIVE + ",v0=deadbeef", LIVE.replace(",v1=", ",v1=00,v1="), LIVE.replace(",", ", ")};
        for (String header : headers) {
            Webhooks.verify(STRIPE, STRIPE_BODY, mapOf("Stripe-Signature", header), "whsec_live", 1700000100L);
        }
        assertEquals(NO_MATCH, refused(STRIPE, STRIPE_BODY, mapOf("stripe-signature", LIVE.replace("v1=", "v0=")), "whsec_live", 1700000000L));
    }

    @Test
    public void refusesStaleCompositeHeadersMissingTimestampsChangedBodiesAndWrongSecrets() {
        assertEquals("the webhook was signed at 1700000000, more than 300 s from now", refused(STRIPE, STRIPE_BODY, mapOf("stripe-signature", LIVE), "whsec_live", 1700000301L));
        assertEquals("the webhook was signed at 1700000000, more than 300 s from now", refused(STRIPE, STRIPE_BODY, mapOf("stripe-signature", LIVE), "whsec_live", 1699999699L));
        assertEquals("missing or invalid t in the stripe-signature header", refused(STRIPE, STRIPE_BODY, mapOf("stripe-signature", LIVE.replace("t=1700000000,", "")), "whsec_live", 1700000000L));
        assertEquals("missing or invalid t in the stripe-signature header", refused(STRIPE, STRIPE_BODY, mapOf("stripe-signature", LIVE.replace("t=1700000000", "t=abc")), "whsec_live", 1700000000L));
        assertEquals(NO_MATCH, refused(STRIPE, "{\"id\":\"evt_2\"}".getBytes(StandardCharsets.UTF_8), mapOf("stripe-signature", LIVE), "whsec_live", 1700000000L));
        assertEquals(NO_MATCH, refused(STRIPE, STRIPE_BODY, mapOf("stripe-signature", LIVE), "whsec_other", 1700000000L));
        assertEquals(NO_MATCH, refused(STRIPE, STRIPE_BODY, mapOf("stripe-signature", LIVE.replace("t=1700000000", "t=1700000200")), "whsec_live", 1700000200L));
        assertEquals("missing stripe-signature header", refused(STRIPE, STRIPE_BODY, Collections.<String, String>emptyMap(), "whsec_live", 1700000000L));
    }

    @Test
    public void acceptsAnyOfSeveralSecrets() {
        Map<String, String> headers = mapOf("stripe-signature", PREVIOUS);
        Webhooks.verify(STRIPE, STRIPE_BODY, headers, Arrays.asList("whsec_live", "whsec_previous"), 1700000000L);
        Webhooks.verify(STRIPE, STRIPE_BODY, headers, Collections.singletonList("whsec_previous"), 1700000000L);
        assertEquals(NO_MATCH, assertThrows(WebhookSignatureException.class, () -> Webhooks.verify(STRIPE, STRIPE_BODY, headers, Arrays.asList("whsec_live", "whsec_older"), 1700000000L)).getMessage());
        assertEquals("no secret was given to verify the webhook with", assertThrows(WebhookSignatureException.class, () -> Webhooks.verify(STRIPE, STRIPE_BODY, headers, Collections.<String>emptyList(), 1700000000L)).getMessage());
        // A secret that is not valid base64 does not stop the others from being tried; alone it is reported.
        Webhooks.verify(STANDARD, BODY, HEADERS, Arrays.asList("whsec_not base64!", SECRET), 1614265330L);
        assertEquals("the secret is not valid base64", refused(STANDARD, BODY, HEADERS, "whsec_not base64!", 1614265330L));
        assertEquals(NO_MATCH, assertThrows(WebhookSignatureException.class, () -> Webhooks.verify(STANDARD, BODY, HEADERS, Arrays.asList("whsec_not base64!", "whsec_AAAA"), 1614265330L)).getMessage());
    }

    @Test
    public void supportsHmacSha1AndSha512() {
        byte[] body = "{\"hello\":\"world\"}".getBytes(StandardCharsets.UTF_8);
        String[][] cases = {
            {"sha1", "hex", "sha1=", "3774a10b725bed2347928357a452df18e162e32e"},
            {"sha512", "base64", "v1,", "qQHCJbyb8cXvoBKlfG0c23lIIf7Wg0xy1gJ+LImHLG5LlH5tXEjnNOmT+GbqL9IcHHofNGAFvB96CAlFdxdB+A=="},
            {"sha512", "hex", "", "a901c225bc9bf1c5efa012a57c6d1cdb794821fed6834c72d6027e2c89872c6e4b947e6d5c48e734e993f866ea2fd21c1c7a1f346005bc1f7a080945771741f8"},
            {"sha256", "hex", "", "d5d644dccc0b0763243db8acd3c44bab4adda9a2511ed24f2ba86379ff0f8a66"},
        };
        for (String[] item : cases) {
            Webhooks.Signature signature = new Webhooks.Signature(item[0], "x-signature", item[1], item[2], null, null, null, "{body}", null, null, 0, "text", null);
            Map<String, String> headers = mapOf("x-signature", item[2] + item[3]);
            Webhooks.verify(signature, body, headers, "s3cret", 0L);
            assertEquals(NO_MATCH, refused(signature, body, headers, "other", 0L));
        }
        // The algorithm matters: a SHA-256 signature does not verify as SHA-1 or SHA-512.
        for (String algorithm : new String[] {"sha1", "sha512"}) {
            Webhooks.Signature signature = new Webhooks.Signature(algorithm, "x-signature", "hex", "sha256=", null, null, null, "{body}", null, null, 0, "text", null);
            assertEquals(NO_MATCH, refused(signature, body, mapOf("x-signature", "sha256=d5d644dccc0b0763243db8acd3c44bab4adda9a2511ed24f2ba86379ff0f8a66"), "s3cret", 0L));
        }
        Webhooks.Signature unknown = new Webhooks.Signature("md5", "x-signature", "hex", null, null, null, null, "{body}", null, null, 0, "text", null);
        assertEquals("unsupported signature algorithm md5", refused(unknown, body, Collections.<String, String>emptyMap(), "s3cret", 0L));
    }
}
