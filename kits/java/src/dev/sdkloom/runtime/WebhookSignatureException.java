// sdkloom Java kit: the error for a webhook that fails verification.
package dev.sdkloom.runtime;

// @block       webhooks.error
// @summary     The webhook was not signed with the secret, or is too old or too new; named WebhookSignatureError like in the other languages.
// @versions    >=8
// @source      [1] https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md
// @quote       [1] "has a timestamp that is within some allowable tolerance of the current timestamp to prevent replay attacks."
// @retrieved   2026-12-05
// @tests       tests/dev/sdkloom/runtime/WebhooksTest.java
// @requirement SDKL-HOOK-001
public final class WebhookSignatureException extends RuntimeException {
    private static final long serialVersionUID = 1L;

    public WebhookSignatureException(String message) {
        super(message);
    }

    /** The name the other languages use for this error. */
    public String name() {
        return "WebhookSignatureError";
    }
}
// @end
