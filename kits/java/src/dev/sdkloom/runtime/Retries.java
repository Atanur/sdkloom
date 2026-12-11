// sdkloom Java kit: the retry loop.
package dev.sdkloom.runtime;

import java.time.ZonedDateTime;
import java.time.format.DateTimeFormatter;
import java.time.format.DateTimeParseException;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import java.util.UUID;
import java.util.function.DoubleSupplier;
import java.util.regex.Pattern;

// @block       client.retry
// @summary     Repeats a request whose outcome is retryable (408, 429, 5xx, or a network or timeout transport error) up to RetryPolicy.maxRetries times, but only when the method is idempotent, the request carries the idempotency header or the policy allows it; waits min(maxDelayMs, initialDelayMs * 2^(n-1)) with optional jitter, or the Retry-After delta-seconds or HTTP-date capped at maxDelayMs, on the client's Clock; checks the Cancellation before each attempt and during the wait; adds a random UUID idempotency key to a POST or PATCH when the policy asks for one.
// @versions    >=8
// @source      [1] https://www.rfc-editor.org/rfc/rfc9110#section-10.2.3
// @quote       [1] "The Retry-After field value can be either an HTTP-date or a number of seconds to delay after receiving the response."
// @source      [2] https://www.rfc-editor.org/rfc/rfc9110#section-9.2.2
// @quote       [2] "A request method is considered "idempotent" if the intended effect on the server of multiple identical requests with that method is the same as the effect for a single such request."
// @retrieved   2026-12-11
// @tests       tests/dev/sdkloom/runtime/RetryTest.java
// @requirement SDKL-RETRY-001
// @requirement SDKL-RETRY-002
// @requirement SDKL-RETRY-003
// @requirement SDKL-ERR-004
// @requirement SDKL-LIFE-002
final class Retries {
    private static final Set<String> IDEMPOTENT = new HashSet<>(Arrays.asList("GET", "HEAD", "OPTIONS", "PUT", "DELETE", "TRACE"));
    private static final Set<String> NON_IDEMPOTENT = new HashSet<>(Arrays.asList("POST", "PATCH"));
    private static final Pattern DELTA_SECONDS = Pattern.compile("^[0-9]+$");
    private static final long MILLIS_PER_SECOND = 1000L;
    private static final int MAX_SHIFT = 62;
    private static final double JITTER_FLOOR = 0.5;

    private Retries() {
    }

    /** Sends the request through attempt, repeating it as the policy says. */
    static HttpResponse run(RetryPolicy policy, HttpRequest request, Next attempt, Clock clock, Cancellation cancellation, DoubleSupplier random) {
        HttpRequest current = withAutoKey(policy, request);
        boolean repeatable = repeatable(policy, current);
        for (int n = 1; ; n++) {
            if (cancellation != null) {
                cancellation.throwIfCancelled();
            }
            boolean more = repeatable && n <= policy.maxRetries();
            long delay;
            try {
                HttpResponse response = attempt.call(current);
                if (!more || !ApiException.retryableStatus(response.status())) {
                    return response;
                }
                delay = delayFor(policy, response, n, clock, random.getAsDouble());
            } catch (TransportException error) {
                if (!more || !error.retryable()) {
                    throw error;
                }
                delay = backoff(policy, n, random.getAsDouble());
            }
            sleep(clock, delay, cancellation);
        }
    }

    private static HttpRequest withAutoKey(RetryPolicy policy, HttpRequest request) {
        boolean needsKey = policy.autoIdempotencyKey()
            && NON_IDEMPOTENT.contains(request.method().toUpperCase(Locale.ROOT))
            && request.header(policy.idempotencyHeader()) == null;
        return needsKey ? request.withHeader(policy.idempotencyHeader(), UUID.randomUUID().toString()) : request;
    }

    private static boolean repeatable(RetryPolicy policy, HttpRequest request) {
        return IDEMPOTENT.contains(request.method().toUpperCase(Locale.ROOT))
            || request.header(policy.idempotencyHeader()) != null
            || policy.retryNonIdempotent();
    }

    /** The wait before attempt n + 1: Retry-After when the response has a readable one, else the backoff. */
    private static long delayFor(RetryPolicy policy, HttpResponse response, int n, Clock clock, double random) {
        String header = response.header("retry-after");
        Long afterMs = header == null ? null : retryAfterMs(header, clock.epochMs());
        if (afterMs == null) {
            return backoff(policy, n, random);
        }
        return Math.max(0L, Math.min(policy.maxDelayMs(), afterMs));
    }

    /** min(maxDelayMs, initialDelayMs * 2^(n-1)), times a factor in [0.5, 1.0) when jitter is on; random is in [0, 1). */
    static long backoff(RetryPolicy policy, int n, double random) {
        int shift = n - 1;
        long delay = policy.maxDelayMs();
        if (shift < MAX_SHIFT && policy.initialDelayMs() <= (Long.MAX_VALUE >> shift)) {
            delay = Math.min(policy.maxDelayMs(), policy.initialDelayMs() << shift);
        }
        return policy.jitter() ? (long) (delay * (JITTER_FLOOR + random * (1.0 - JITTER_FLOOR))) : delay;
    }

    /** A Retry-After value as milliseconds from now (negative for a date in the past), or null when it cannot be read. */
    static Long retryAfterMs(String value, long nowEpochMs) {
        String text = value.trim();
        if (DELTA_SECONDS.matcher(text).matches()) {
            try {
                long seconds = Long.parseLong(text);
                return seconds > Long.MAX_VALUE / MILLIS_PER_SECOND ? Long.MAX_VALUE : seconds * MILLIS_PER_SECOND;
            } catch (NumberFormatException tooLong) {
                return Long.MAX_VALUE;
            }
        }
        try {
            return ZonedDateTime.parse(text, DateTimeFormatter.RFC_1123_DATE_TIME).toInstant().toEpochMilli() - nowEpochMs;
        } catch (DateTimeParseException unreadable) {
            return null;
        }
    }

    /** Waits on the clock; a cancellation ends the wait with a "cancelled" TransportException. */
    static void sleep(Clock clock, long ms, Cancellation cancellation) {
        if (cancellation == null) {
            clock.sleep(ms);
            return;
        }
        cancellation.throwIfCancelled();
        Cancellation.Registration registration = cancellation.onCancel(Thread.currentThread()::interrupt);
        try {
            clock.sleep(ms);
        } catch (TransportException interrupted) {
            if (!cancellation.isCancelled()) {
                throw interrupted;
            }
        } finally {
            registration.close();
        }
        if (cancellation.isCancelled()) {
            // Clears the interrupt that cancel() sent, so it does not reach the caller's next blocking call.
            Thread.interrupted();
            throw TransportException.cancelled(null);
        }
    }
}
// @end
