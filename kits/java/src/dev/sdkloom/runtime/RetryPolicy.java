// sdkloom Java kit: when and how a client repeats a request.
package dev.sdkloom.runtime;

import java.util.Objects;

// @block       client.retry_policy
// @summary     The immutable retry policy (maxRetries 0 = off, initialDelayMs 500, maxDelayMs 30000, jitter on, retryNonIdempotent off, idempotencyHeader "Idempotency-Key", autoIdempotencyKey off), built with a builder or changed with withers.
// @versions    >=8
// @source      [1] https://www.rfc-editor.org/rfc/rfc9110#section-9.2.2
// @quote       [1] "A request method is considered "idempotent" if the intended effect on the server of multiple identical requests with that method is the same as the effect for a single such request."
// @retrieved   2026-12-11
// @tests       tests/dev/sdkloom/runtime/RetryTest.java
// @requirement SDKL-RETRY-001
// @requirement SDKL-RETRY-003
public final class RetryPolicy {
    public static final int DEFAULT_MAX_RETRIES = 0;
    public static final long DEFAULT_INITIAL_DELAY_MS = 500L;
    public static final long DEFAULT_MAX_DELAY_MS = 30000L;
    public static final String DEFAULT_IDEMPOTENCY_HEADER = "Idempotency-Key";

    private static final RetryPolicy DEFAULTS = new RetryPolicy(DEFAULT_MAX_RETRIES, DEFAULT_INITIAL_DELAY_MS, DEFAULT_MAX_DELAY_MS, true, false, DEFAULT_IDEMPOTENCY_HEADER, false);

    private final int maxRetries;
    private final long initialDelayMs;
    private final long maxDelayMs;
    private final boolean jitter;
    private final boolean retryNonIdempotent;
    private final String idempotencyHeader;
    private final boolean autoIdempotencyKey;

    private RetryPolicy(int maxRetries, long initialDelayMs, long maxDelayMs, boolean jitter, boolean retryNonIdempotent, String idempotencyHeader, boolean autoIdempotencyKey) {
        if (maxRetries < 0) {
            throw new ArgumentException("maxRetries must not be negative");
        }
        if (initialDelayMs < 0 || maxDelayMs < 0) {
            throw new ArgumentException("delays must not be negative");
        }
        this.maxRetries = maxRetries;
        this.initialDelayMs = initialDelayMs;
        this.maxDelayMs = maxDelayMs;
        this.jitter = jitter;
        this.retryNonIdempotent = retryNonIdempotent;
        this.idempotencyHeader = Objects.requireNonNull(idempotencyHeader, "idempotencyHeader");
        this.autoIdempotencyKey = autoIdempotencyKey;
    }

    /** The defaults: no retries. */
    public static RetryPolicy defaults() {
        return DEFAULTS;
    }

    /** The defaults with maxRetries set, e.g. RetryPolicy.retries(3). */
    public static RetryPolicy retries(int maxRetries) {
        return DEFAULTS.withMaxRetries(maxRetries);
    }

    public static Builder builder() {
        return new Builder(DEFAULTS);
    }

    /** A builder that starts from this policy. */
    public Builder toBuilder() {
        return new Builder(this);
    }

    public int maxRetries() {
        return maxRetries;
    }

    public long initialDelayMs() {
        return initialDelayMs;
    }

    public long maxDelayMs() {
        return maxDelayMs;
    }

    public boolean jitter() {
        return jitter;
    }

    public boolean retryNonIdempotent() {
        return retryNonIdempotent;
    }

    public String idempotencyHeader() {
        return idempotencyHeader;
    }

    public boolean autoIdempotencyKey() {
        return autoIdempotencyKey;
    }

    public RetryPolicy withMaxRetries(int value) {
        return toBuilder().maxRetries(value).build();
    }

    public RetryPolicy withInitialDelayMs(long value) {
        return toBuilder().initialDelayMs(value).build();
    }

    public RetryPolicy withMaxDelayMs(long value) {
        return toBuilder().maxDelayMs(value).build();
    }

    public RetryPolicy withJitter(boolean value) {
        return toBuilder().jitter(value).build();
    }

    public RetryPolicy withRetryNonIdempotent(boolean value) {
        return toBuilder().retryNonIdempotent(value).build();
    }

    public RetryPolicy withIdempotencyHeader(String value) {
        return toBuilder().idempotencyHeader(value).build();
    }

    public RetryPolicy withAutoIdempotencyKey(boolean value) {
        return toBuilder().autoIdempotencyKey(value).build();
    }

    @Override
    public String toString() {
        return "RetryPolicy{maxRetries=" + maxRetries + ", initialDelayMs=" + initialDelayMs + ", maxDelayMs=" + maxDelayMs + ", jitter=" + jitter
            + ", retryNonIdempotent=" + retryNonIdempotent + ", idempotencyHeader=" + idempotencyHeader + ", autoIdempotencyKey=" + autoIdempotencyKey + "}";
    }

    /** Builds a RetryPolicy; every option starts at its default (or at the policy toBuilder() was called on). */
    public static final class Builder {
        private int maxRetries;
        private long initialDelayMs;
        private long maxDelayMs;
        private boolean jitter;
        private boolean retryNonIdempotent;
        private String idempotencyHeader;
        private boolean autoIdempotencyKey;

        private Builder(RetryPolicy from) {
            this.maxRetries = from.maxRetries;
            this.initialDelayMs = from.initialDelayMs;
            this.maxDelayMs = from.maxDelayMs;
            this.jitter = from.jitter;
            this.retryNonIdempotent = from.retryNonIdempotent;
            this.idempotencyHeader = from.idempotencyHeader;
            this.autoIdempotencyKey = from.autoIdempotencyKey;
        }

        /** Retries after the first attempt; 0 turns retries off. */
        public Builder maxRetries(int value) {
            this.maxRetries = value;
            return this;
        }

        /** The delay before the first retry; it doubles for each later one. */
        public Builder initialDelayMs(long value) {
            this.initialDelayMs = value;
            return this;
        }

        /** The longest delay, also the cap for Retry-After. */
        public Builder maxDelayMs(long value) {
            this.maxDelayMs = value;
            return this;
        }

        /** Multiplies each backoff delay by a random factor in [0.5, 1.0). */
        public Builder jitter(boolean value) {
            this.jitter = value;
            return this;
        }

        /** Retries POST and PATCH even without an idempotency key. */
        public Builder retryNonIdempotent(boolean value) {
            this.retryNonIdempotent = value;
            return this;
        }

        /** The header an idempotency key is sent in. */
        public Builder idempotencyHeader(String value) {
            this.idempotencyHeader = value;
            return this;
        }

        /** Gives a POST or PATCH without a key a random UUID v4 key, the same on every attempt. */
        public Builder autoIdempotencyKey(boolean value) {
            this.autoIdempotencyKey = value;
            return this;
        }

        public RetryPolicy build() {
            return new RetryPolicy(maxRetries, initialDelayMs, maxDelayMs, jitter, retryNonIdempotent, idempotencyHeader, autoIdempotencyKey);
        }
    }
}
// @end
