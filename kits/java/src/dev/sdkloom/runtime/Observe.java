// sdkloom Java kit: request lifecycle events, W3C trace context and a tracer hook. No dependencies.
package dev.sdkloom.runtime;

import java.security.SecureRandom;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.regex.Pattern;

// @block       observe.lifecycle
// @summary     Built-in request lifecycle events (request.start, request.retry, request.end, request.error) with operation, method, path, query-free url, attempt, status, durationMs and requestId, a W3C traceparent formatter and parser, and a Tracer hook that adapts to OpenTelemetry or any logger without a dependency.
// @versions    >=8
// @source      [1] https://www.w3.org/TR/trace-context/
// @quote       [1] "The traceparent HTTP header field identifies the incoming request in a tracing system."
// @source      [2] https://docs.oracle.com/en/java/javase/11/docs/api/java.base/java/security/SecureRandom.html
// @quote       [2] "This class provides a cryptographically strong random number generator (RNG)."
// @retrieved   2026-12-08
// @tests       tests/dev/sdkloom/runtime/ObserveTest.java
// @requirement SDKL-OBS-001
// @requirement SDKL-OBS-002
public final class Observe {
    public static final String REQUEST_START = "request.start";
    public static final String REQUEST_RETRY = "request.retry";
    public static final String REQUEST_END = "request.end";
    public static final String REQUEST_ERROR = "request.error";

    private static final Pattern HEX = Pattern.compile("^[0-9a-f]+$");
    private static final Pattern ZEROS = Pattern.compile("^0+$");
    private static final int TRACE_ID_LENGTH = 32;
    private static final int SPAN_ID_LENGTH = 16;
    private static final int FLAGS_LENGTH = 2;
    private static final int SAMPLED_FLAG = 1;
    private static final int PARTS = 4;
    private static final SecureRandom RANDOM = new SecureRandom();
    private static final char[] DIGITS = "0123456789abcdef".toCharArray();

    private Observe() {
    }

    /** What a span learns when its call finishes. status and requestId are null without a response, error is null unless the call failed. */
    public static final class SpanResult {
        private final Integer status;
        private final String requestId;
        private final int attempts;
        private final long durationMs;
        private final String error;

        public SpanResult(Integer status, String requestId, int attempts, long durationMs, String error) {
            this.status = status;
            this.requestId = requestId;
            this.attempts = attempts;
            this.durationMs = durationMs;
            this.error = error;
        }

        public Integer status() {
            return status;
        }

        public String requestId() {
            return requestId;
        }

        public int attempts() {
            return attempts;
        }

        public long durationMs() {
            return durationMs;
        }

        public String error() {
            return error;
        }
    }

    /** One traced call. traceparent(), when not null, is sent as the traceparent header. */
    public interface Span {
        default String traceparent() {
            return null;
        }

        void end(SpanResult result);
    }

    /** Starts a span per call; adapts to OpenTelemetry (spanBuilder(name) with the attributes) or to a logger. */
    @FunctionalInterface
    public interface Tracer {
        Span startSpan(String name, Map<String, Object> attributes);
    }

    /** The parts of a traceparent header. */
    public static final class Traceparent {
        private final String traceId;
        private final String spanId;
        private final boolean sampled;

        Traceparent(String traceId, String spanId, boolean sampled) {
            this.traceId = traceId;
            this.spanId = spanId;
            this.sampled = sampled;
        }

        public String traceId() {
            return traceId;
        }

        public String spanId() {
            return spanId;
        }

        public boolean sampled() {
            return sampled;
        }
    }

    /** Receives each event as (level, name, fields) for a structured logger. */
    @FunctionalInterface
    public interface Log {
        void log(String level, String name, Map<String, Object> fields);
    }

    private static String randomHex(int length) {
        byte[] bytes = new byte[length / 2];
        RANDOM.nextBytes(bytes);
        char[] text = new char[length];
        for (int i = 0; i < bytes.length; i++) {
            text[i * 2] = DIGITS[(bytes[i] >> 4) & 0xf];
            text[i * 2 + 1] = DIGITS[bytes[i] & 0xf];
        }
        String result = new String(text);
        return ZEROS.matcher(result).matches() ? result.substring(0, length - 1) + "1" : result;
    }

    /** A random 32-hex-digit trace id that is not all zeros. */
    public static String newTraceId() {
        return randomHex(TRACE_ID_LENGTH);
    }

    /** A random 16-hex-digit span id that is not all zeros. */
    public static String newSpanId() {
        return randomHex(SPAN_ID_LENGTH);
    }

    private static boolean isId(String value, int length) {
        return value.length() == length && HEX.matcher(value).matches() && !ZEROS.matcher(value).matches();
    }

    /** "00-<trace id>-<span id>-<flags>"; the ids must be lower-case hex of the right length and not all zeros. */
    public static String formatTraceparent(String traceId, String spanId, boolean sampled) {
        if (!isId(traceId, TRACE_ID_LENGTH)) {
            throw new IllegalArgumentException("trace id must be 32 lower-case hex digits and not all zeros");
        }
        if (!isId(spanId, SPAN_ID_LENGTH)) {
            throw new IllegalArgumentException("span id must be 16 lower-case hex digits and not all zeros");
        }
        return "00-" + traceId + "-" + spanId + (sampled ? "-01" : "-00");
    }

    /** A new sampled traceparent with random ids. */
    public static String newTraceparent() {
        return formatTraceparent(newTraceId(), newSpanId(), true);
    }

    /** Reads a traceparent header; null when it is malformed (so a caller starts a new trace). */
    public static Traceparent parseTraceparent(String value) {
        String[] parts = value.trim().split("-", -1);
        if (parts.length < PARTS) {
            return null;
        }
        String version = parts[0];
        String traceId = parts[1];
        String spanId = parts[2];
        String flags = parts[3];
        if (version.length() != FLAGS_LENGTH || !HEX.matcher(version).matches() || "ff".equals(version)) {
            return null;
        }
        if ("00".equals(version) && parts.length != PARTS) {
            return null;
        }
        if (!isId(traceId, TRACE_ID_LENGTH) || !isId(spanId, SPAN_ID_LENGTH)) {
            return null;
        }
        if (flags.length() != FLAGS_LENGTH || !HEX.matcher(flags).matches()) {
            return null;
        }
        return new Traceparent(traceId, spanId, (Integer.parseInt(flags, 16) & SAMPLED_FLAG) == SAMPLED_FLAG);
    }

    /** A URL without its query string and fragment: both can carry credentials. */
    public static String safeUrl(String url) {
        int cut = url.length();
        int query = url.indexOf('?');
        int fragment = url.indexOf('#');
        if (query >= 0) {
            cut = Math.min(cut, query);
        }
        if (fragment >= 0) {
            cut = Math.min(cut, fragment);
        }
        return url.substring(0, cut);
    }

    /** A listener that writes every event to log: "error" for request.error, "warn" for request.retry, else "info". */
    public static EventListener logListener(Log log) {
        return (name, fields) -> log.log(REQUEST_ERROR.equals(name) ? "error" : REQUEST_RETRY.equals(name) ? "warn" : "info", name, fields);
    }

    /** The request id a response carries: x-request-id, request-id or x-amzn-requestid (first found, any letter case). */
    public static String requestIdOf(HttpResponse response) {
        if (response == null) {
            return null;
        }
        for (String name : new String[] {"x-request-id", "request-id", "x-amzn-requestid"}) {
            String value = response.header(name);
            if (value != null && !value.isEmpty()) {
                return value;
            }
        }
        return null;
    }

    /** Reports the lifecycle of one call to the listeners and the tracer; neither can break the call. */
    public static final class CallObserver {
        private final Emitter emitter;
        private final Clock clock;
        private final OperationInfo operation;
        private final long startedAt;
        private final Span span;
        private final HttpRequest request;
        private int attempts;
        private final Map<String, Object> previous = new LinkedHashMap<>();

        CallObserver(Emitter emitter, Clock clock, Tracer tracer, OperationInfo operation, HttpRequest first) {
            this.emitter = emitter;
            this.clock = clock;
            this.operation = operation;
            this.startedAt = clock.now();
            Span started = null;
            if (tracer != null) {
                try {
                    Map<String, Object> attributes = new LinkedHashMap<>();
                    attributes.put("http.request.method", operation.method());
                    attributes.put("url.full", safeUrl(first.url()));
                    attributes.put("sdkloom.operation", operation.name());
                    attributes.put("sdkloom.path", operation.path());
                    started = tracer.startSpan(operation.method() + " " + operation.path(), Collections.unmodifiableMap(attributes));
                } catch (RuntimeException error) {
                    report("tracer.startSpan", error);
                }
            }
            this.span = started;
            String parent = span == null ? null : span.traceparent();
            this.request = parent == null || first.header("traceparent") != null ? first : first.withHeader("traceparent", parent);
            emitter.emit(REQUEST_START, base(request, 1));
        }

        /** The request, with a traceparent header when the tracer's span has one and the request has none. */
        public HttpRequest request() {
            return request;
        }

        private void report(String event, RuntimeException error) {
            Map<String, Object> fields = new LinkedHashMap<>();
            fields.put("event", event);
            fields.put("error", String.valueOf(error.getMessage()));
            emitter.emit(Emitter.LISTENER_ERROR, Collections.unmodifiableMap(fields));
        }

        private Map<String, Object> base(HttpRequest current, int attempt) {
            Map<String, Object> fields = new LinkedHashMap<>();
            fields.put("operation", operation.name());
            fields.put("method", operation.method());
            fields.put("path", operation.path());
            fields.put("url", safeUrl(current.url()));
            fields.put("attempt", attempt);
            return fields;
        }

        /** Counts transport attempts; every attempt after the first reports request.retry. */
        public Next wrap(Next send) {
            return (current) -> {
                attempts++;
                if (attempts > 1) {
                    Map<String, Object> fields = base(current, attempts);
                    fields.putAll(previous);
                    emitter.emit(REQUEST_RETRY, Collections.unmodifiableMap(fields));
                }
                previous.clear();
                try {
                    HttpResponse response = send.call(current);
                    previous.put("status", response.status());
                    return response;
                } catch (RuntimeException error) {
                    previous.put("error", String.valueOf(error.getMessage()));
                    throw error;
                }
            };
        }

        private void finish(String event, Map<String, Object> extra, SpanResult result) {
            Map<String, Object> fields = base(request, attempts);
            fields.putAll(extra);
            fields.put("durationMs", result.durationMs());
            emitter.emit(event, Collections.unmodifiableMap(fields));
            if (span != null) {
                try {
                    span.end(result);
                } catch (RuntimeException error) {
                    report("tracer.end", error);
                }
            }
        }

        /** The final response was a 2xx. */
        public void ok(HttpResponse response) {
            String requestId = requestIdOf(response);
            Map<String, Object> extra = new LinkedHashMap<>();
            extra.put("status", response.status());
            if (requestId != null) {
                extra.put("requestId", requestId);
            }
            finish(REQUEST_END, extra, new SpanResult(response.status(), requestId, attempts, clock.now() - startedAt, null));
        }

        /** The call failed: an ApiException for a non-2xx response, or any exception thrown on the way. */
        public void fail(RuntimeException error) {
            Integer status = null;
            String requestId = null;
            if (error instanceof ApiException) {
                status = ((ApiException) error).status();
                requestId = ((ApiException) error).requestId();
            }
            String message = String.valueOf(error.getMessage());
            Map<String, Object> extra = new LinkedHashMap<>();
            if (status != null) {
                extra.put("status", status);
            }
            if (requestId != null) {
                extra.put("requestId", requestId);
            }
            extra.put("error", message);
            finish(REQUEST_ERROR, extra, new SpanResult(status, requestId, attempts, clock.now() - startedAt, message));
        }
    }

    /** Starts observing one call: emits request.start and asks the tracer for a span. */
    public static CallObserver observe(Emitter emitter, Clock clock, Tracer tracer, OperationInfo operation, HttpRequest first) {
        return new CallObserver(emitter, clock, tracer, operation, first);
    }
}
// @end
