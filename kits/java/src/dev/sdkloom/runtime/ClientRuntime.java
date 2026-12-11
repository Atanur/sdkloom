// sdkloom Java kit: calling one operation.
package dev.sdkloom.runtime;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.UncheckedIOException;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;

// @block       client.call
// @summary     Sends one operation: refuses one newer than the pinned API version, builds URL, headers (with the API version) and body, runs the middleware chain, sends it and turns the response into a result or an error. A stream body is passed to the transport unread and a stream result is the response body as it arrives; neither is collected in memory.
// @versions    >=8
// @source      [1] https://www.rfc-editor.org/rfc/rfc9110#section-15.5
// @quote       [1] "The 4xx (Client Error) class of status code indicates that the client seems to have erred."
// @source      [2] https://www.rfc-editor.org/rfc/rfc9110#section-15.6
// @quote       [2] "The 5xx (Server Error) class of status code indicates that the server is aware that it has erred or is incapable of performing the requested method."
// @retrieved   2026-12-05
// @tests       tests/dev/sdkloom/runtime/ClientTest.java
// @requirement SDKL-ERR-001
// @requirement SDKL-PIPE-001
// @requirement SDKL-OBS-001
// @requirement SDKL-HTTP-014
public final class ClientRuntime {
    private static final String JSON = "application/json";
    private static final String EVENTS = "text/event-stream";
    private static final String BYTES = "application/octet-stream";

    private final String baseUrl;
    private final Transport transport;
    private final Clock clock;
    private final State state;
    private final List<MiddlewareEntry> middleware;
    private final Map<String, MiddlewareEntry> registry;
    private final List<MiddlewareEntry> userMiddleware;
    private final Emitter emitter;
    private final Long timeoutMs;
    private final List<String> allowedPaginationOrigins;
    private final SdkInfo sdk;
    private final ApiVersion apiVersion;
    private final Observe.Tracer tracer;

    /** The API version a client is pinned to (value), the header that carries it and every version, oldest first. */
    public static final class ApiVersion {
        final String header;
        final String value;
        final List<String> values;

        public ApiVersion(String header, String value, List<String> values) {
            this.header = header;
            this.value = value;
            this.values = Collections.unmodifiableList(new ArrayList<>(values));
        }

        /** Refuses an operation newer than the pinned version, or a version the SDK does not know. */
        public void check(String operation, String since) {
            int pinned = values.indexOf(value);
            if (pinned < 0) {
                throw new ArgumentException("unknown API version " + value + "; this SDK knows " + String.join(", ", values));
            }
            if (since != null && values.indexOf(since) > pinned) {
                throw new ArgumentException(operation + " needs API version " + since + " or later; this client uses " + value);
            }
        }
    }

    public ClientRuntime(String baseUrl, Transport transport, Clock clock, List<MiddlewareEntry> middleware, Map<String, MiddlewareEntry> registry,
            List<MiddlewareEntry> userMiddleware, List<EventListener> listeners, Long timeoutMs) {
        this(baseUrl, transport, clock, middleware, registry, userMiddleware, listeners, timeoutMs, SdkInfo.UNKNOWN);
    }

    public ClientRuntime(String baseUrl, Transport transport, Clock clock, List<MiddlewareEntry> middleware, Map<String, MiddlewareEntry> registry,
            List<MiddlewareEntry> userMiddleware, List<EventListener> listeners, Long timeoutMs, SdkInfo sdk) {
        this(baseUrl, transport, clock, middleware, registry, userMiddleware, listeners, timeoutMs, sdk, null);
    }

    public ClientRuntime(String baseUrl, Transport transport, Clock clock, List<MiddlewareEntry> middleware, Map<String, MiddlewareEntry> registry,
            List<MiddlewareEntry> userMiddleware, List<EventListener> listeners, Long timeoutMs, SdkInfo sdk, ApiVersion apiVersion) {
        this(baseUrl, transport, clock, middleware, registry, userMiddleware, listeners, timeoutMs, sdk, apiVersion, Collections.<String>emptyList());
    }

    public ClientRuntime(String baseUrl, Transport transport, Clock clock, List<MiddlewareEntry> middleware, Map<String, MiddlewareEntry> registry,
            List<MiddlewareEntry> userMiddleware, List<EventListener> listeners, Long timeoutMs, SdkInfo sdk, ApiVersion apiVersion, List<String> allowedPaginationOrigins) {
        this(baseUrl, transport, clock, middleware, registry, userMiddleware, listeners, timeoutMs, sdk, apiVersion, allowedPaginationOrigins, null);
    }

    /** As above, with a tracer that gets a span per call and whose traceparent is sent; null for none. */
    public ClientRuntime(String baseUrl, Transport transport, Clock clock, List<MiddlewareEntry> middleware, Map<String, MiddlewareEntry> registry,
            List<MiddlewareEntry> userMiddleware, List<EventListener> listeners, Long timeoutMs, SdkInfo sdk, ApiVersion apiVersion, List<String> allowedPaginationOrigins, Observe.Tracer tracer) {
        this.tracer = tracer;
        this.apiVersion = apiVersion;
        this.sdk = sdk;
        this.baseUrl = baseUrl;
        this.transport = transport;
        this.clock = clock;
        this.state = new State(clock);
        this.middleware = Collections.unmodifiableList(new ArrayList<>(middleware));
        this.registry = Collections.unmodifiableMap(new LinkedHashMap<>(registry));
        this.userMiddleware = Collections.unmodifiableList(new ArrayList<>(userMiddleware));
        this.emitter = new Emitter(listeners);
        this.timeoutMs = timeoutMs;
        this.allowedPaginationOrigins = Collections.unmodifiableList(new ArrayList<>(allowedPaginationOrigins));
    }

    /** The next page's URL, resolved against the base URL and refused when it leaves the allowed origins. */
    public String pageUrl(String target) {
        return Links.resolvePage(baseUrl, target, allowedPaginationOrigins);
    }

    private static boolean present(Object value) {
        return value != null;
    }

    private static byte[] readAll(Object value) {
        if (value instanceof byte[]) {
            return (byte[]) value;
        }
        try (InputStream stream = (InputStream) value) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] chunk = new byte[8192];
            for (int read = stream.read(chunk); read != -1; read = stream.read(chunk)) {
                out.write(chunk, 0, read);
            }
            return out.toByteArray();
        } catch (IOException error) {
            throw new UncheckedIOException(error);
        }
    }

    private HttpRequest buildRequest(OperationSpec spec, Map<String, Object> args, String url) {
        Map<String, Object> pathParams = new java.util.LinkedHashMap<>();
        List<Map.Entry<String, ?>> query = new ArrayList<>();
        List<String[]> headerParams = new ArrayList<>();
        for (OperationSpec.Param param : spec.params) {
            Object value = args.get(param.name);
            if ("path".equals(param.location)) {
                pathParams.put(param.name, value);
            } else if ("query".equals(param.location)) {
                query.add(new java.util.AbstractMap.SimpleImmutableEntry<>(param.name, value));
            } else if (present(value)) {
                headerParams.add(new String[] {param.name, Urls.scalar(value)});
            }
        }
        Object bodyValue = args.get("body");
        byte[] body = null;
        InputStream stream = null;
        String contentType = null;
        if (spec.body != null && present(bodyValue)) {
            if ("stream".equals(spec.body) && bodyValue instanceof InputStream) {
                // Sent as it is read: never collected into memory.
                stream = (InputStream) bodyValue;
                contentType = spec.contentType != null ? spec.contentType : BYTES;
            } else if ("multipart".equals(spec.body)) {
                String boundary = MultipartForm.boundary();
                MultipartForm form = (MultipartForm) bodyValue;
                body = (spec.parts == null ? form : form.check(spec.parts)).encode(boundary);
                contentType = "multipart/form-data; boundary=" + boundary;
            } else if ("form".equals(spec.body)) {
                body = Form.encode(bodyValue);
                contentType = Form.TYPE;
            } else {
                body = "json".equals(spec.body) ? Json.encode(bodyValue) : readAll(bodyValue);
                contentType = spec.contentType != null ? spec.contentType : "json".equals(spec.body) ? JSON : BYTES;
            }
        }
        String accept = spec.accept != null ? spec.accept : "events".equals(spec.result) ? EVENTS : "bytes".equals(spec.result) || "stream".equals(spec.result) ? "*/*" : JSON;
        String target = url == null ? Urls.build(baseUrl, spec.path, pathParams, query) : Links.resolve(baseUrl, url);
        List<Map.Entry<String, String>> none = Collections.<Map.Entry<String, String>>emptyList();
        HttpRequest request = (stream != null ? HttpRequest.streaming(spec.method, target, none, stream) : new HttpRequest(spec.method, target, none, body)).withHeader("accept", accept);
        if (apiVersion != null) {
            request = request.withHeader(apiVersion.header, apiVersion.value);
        }
        if (contentType != null) {
            request = request.withHeader("content-type", contentType);
        }
        for (String[] header : headerParams) {
            request = request.withHeader(header[0], header[1]);
        }
        return request;
    }

    private static Object readResult(OperationSpec spec, HttpResponse response) {
        if (spec.result == null) {
            return null;
        }
        if ("events".equals(spec.result)) {
            return new EventStream<>(response.bodyStream(), spec.decode);
        }
        if ("stream".equals(spec.result)) {
            // The body as it arrives; checking it for emptiness would mean reading it.
            if (spec.optional) {
                return response.status() == 204 || response.status() == 205 ? Optional.empty() : Optional.of(response.bodyStream());
            }
            return response.bodyStream();
        }
        // No content follows a 204 or 205, and a HEAD answer has none: nothing reaches a JSON parser.
        boolean empty = response.status() == 204 || response.status() == 205 || response.body().length == 0;
        if (empty && spec.optional) {
            return Optional.empty();
        }
        Object result = readBody(spec, response, empty);
        return spec.optional ? Optional.ofNullable(result) : result;
    }

    /** A JSON result whose response has no body: a nullable result (its decoder accepts null) reads as null, any other is a DecodeException that names the missing body. */
    private static Object readNoBody(OperationSpec spec, HttpResponse response) {
        if (spec.decode != null) {
            try {
                return spec.decode.decode(null, "$");
            } catch (DecodeException ignored) {
                // Falls through to the error that names the missing body.
            }
        }
        throw new DecodeException("$", "expected a JSON body, got none (status " + response.status() + ")");
    }

    private static Object readBody(OperationSpec spec, HttpResponse response, boolean empty) {
        if ("json".equals(spec.result)) {
            if (empty) {
                return readNoBody(spec, response);
            }
            Object value = response.json();
            return spec.decode == null ? value : spec.decode.decode(value, "$");
        }
        if ("text".equals(spec.result)) {
            return empty ? "" : response.text();
        }
        if ("bytes".equals(spec.result)) {
            return response.body();
        }
        return null;
    }

    private static ApiException errorFor(OperationSpec spec, HttpResponse response) {
        Object body;
        try {
            body = response.json();
        } catch (DecodeException error) {
            body = response.text();
        }
        ErrorFactory factory = spec.errors.get(response.status());
        return factory == null ? new ApiException(response.status(), body, response) : factory.create(response.status(), body, response);
    }

    /** The clock the client sleeps on, e.g. between polls of a long-running operation. */
    public Clock clock() {
        return clock;
    }

    /** Calls an operation; args holds parameters by their definition names and the body under "body". */
    public <T> RawResult<T> call(OperationSpec spec, Map<String, Object> args) {
        return call(spec, args, null);
    }

    /** Calls an operation at url instead of the URL its path and query make (the next page a Link header named). */
    @SuppressWarnings("unchecked")
    public <T> RawResult<T> call(OperationSpec spec, Map<String, Object> args, String url) {
        if (apiVersion != null) {
            apiVersion.check(spec.name, spec.since);
        }
        HttpRequest request = buildRequest(spec, args, url);
        SendOptions options = new SendOptions(timeoutMs, "events".equals(spec.result) || "stream".equals(spec.result));
        Next send = (current) -> transport.send(current, options);
        OperationInfo operation = new OperationInfo(spec.name, spec.method, spec.path);
        Context base = new Context(null, operation, clock, state, emitter, send, sdk);
        Observe.CallObserver observer = Observe.observe(emitter, clock, tracer, operation, request);

        List<MiddlewareEntry> entries = new ArrayList<>();
        for (MiddlewareEntry entry : middleware) {
            if (!spec.skip.contains(entry.name())) {
                entries.add(entry);
            }
        }
        for (String name : spec.use) {
            MiddlewareEntry entry = registry.get(name);
            if (entry == null) {
                throw new IllegalStateException("unknown middleware " + name);
            }
            entries.add(entry);
        }
        entries.addAll(userMiddleware);

        HttpResponse response;
        try {
            response = Pipeline.run(entries, base, observer.request(), observer.wrap(send));
        } catch (RuntimeException error) {
            observer.fail(error);
            throw error;
        }
        if (response.status() < 200 || response.status() > 299) {
            ApiException failure = errorFor(spec, response);
            observer.fail(failure);
            throw failure;
        }
        observer.ok(response);
        return new RawResult<>((T) readResult(spec, response), response);
    }
}
// @end
