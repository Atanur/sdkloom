// sdkloom Java kit: options of one call.
package dev.sdkloom.runtime;

import java.util.AbstractMap;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.Objects;

// @block       client.call_options
// @summary     The options of one call, given as the last argument of an operation method: a timeout (replaces the client's), extra headers, a retry policy (replaces the client's), an idempotency key and a Cancellation.
// @versions    >=8
// @source      [1] https://www.rfc-editor.org/rfc/rfc9110#section-9.2.2
// @quote       [1] "A request method is considered "idempotent" if the intended effect on the server of multiple identical requests with that method is the same as the effect for a single such request."
// @retrieved   2026-12-11
// @tests       tests/dev/sdkloom/runtime/RetryTest.java
// @requirement SDKL-CALL-001
public final class CallOptions {
    private static final CallOptions NONE = new CallOptions(new Builder());

    private final Long timeoutMs;
    private final List<Map.Entry<String, String>> headers;
    private final RetryPolicy retry;
    private final String idempotencyKey;
    private final Cancellation cancellation;

    private CallOptions(Builder builder) {
        this.timeoutMs = builder.timeoutMs;
        this.headers = Collections.unmodifiableList(new ArrayList<>(builder.headers));
        this.retry = builder.retry;
        this.idempotencyKey = builder.idempotencyKey;
        this.cancellation = builder.cancellation;
    }

    /** No options: the client's settings apply. */
    public static CallOptions none() {
        return NONE;
    }

    public static Builder builder() {
        return new Builder();
    }

    /** The timeout of each attempt in milliseconds, or null for the client's. */
    public Long timeoutMs() {
        return timeoutMs;
    }

    /** Extra headers, in the order they were added; they replace headers of the same name. */
    public List<Map.Entry<String, String>> headers() {
        return headers;
    }

    /** The retry policy for this call, or null for the client's. */
    public RetryPolicy retry() {
        return retry;
    }

    /** The idempotency key sent on every attempt, or null. */
    public String idempotencyKey() {
        return idempotencyKey;
    }

    /** The token that cancels the call, or null. */
    public Cancellation cancellation() {
        return cancellation;
    }

    /** Builds CallOptions. */
    public static final class Builder {
        private Long timeoutMs;
        private final List<Map.Entry<String, String>> headers = new ArrayList<>();
        private RetryPolicy retry;
        private String idempotencyKey;
        private Cancellation cancellation;

        private Builder() {
        }

        public Builder timeoutMs(Long value) {
            this.timeoutMs = value;
            return this;
        }

        public Builder header(String name, String value) {
            headers.add(new AbstractMap.SimpleImmutableEntry<>(Objects.requireNonNull(name, "name"), Objects.requireNonNull(value, "value")));
            return this;
        }

        public Builder retry(RetryPolicy value) {
            this.retry = value;
            return this;
        }

        public Builder idempotencyKey(String value) {
            this.idempotencyKey = value;
            return this;
        }

        public Builder cancellation(Cancellation value) {
            this.cancellation = value;
            return this;
        }

        public CallOptions build() {
            return new CallOptions(this);
        }
    }
}
// @end
