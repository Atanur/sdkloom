// sdkloom Java kit: the capabilities a middleware receives.
package dev.sdkloom.runtime;

import java.util.Collections;
import java.util.Map;
import java.util.OptionalLong;

// @block       context.create
// @summary     What a middleware gets as ctx: its config, the operation, a clock, per-client state, events and a way to send extra requests.
// @versions    >=8
// @source      [1] https://docs.oracle.com/en/java/javase/11/docs/api/java.base/java/util/concurrent/ConcurrentHashMap.html
// @quote       [1] "A hash table supporting full concurrency of retrievals and high expected concurrency for updates."
// @source      [2] https://docs.oracle.com/en/java/javase/11/docs/api/java.base/java/lang/System.html#nanoTime()
// @quote       [2] "This method can only be used to measure elapsed time and is not related to any other notion of system or wall-clock time."
// @retrieved   2026-12-05
// @tests       tests/dev/sdkloom/runtime/ClientTest.java
// @requirement SDKL-PIPE-002
// @requirement SDKL-CALL-001
public final class Context {
    private final Map<String, Object> config;
    private final OperationInfo operation;
    private final Clock clock;
    private final State state;
    private final Emitter emitter;
    private final Next send;
    private final SdkInfo sdk;
    private final OptionalLong timeoutMs;

    public Context(Map<String, Object> config, OperationInfo operation, Clock clock, State state, Emitter emitter, Next send, SdkInfo sdk, OptionalLong timeoutMs) {
        this.config = config == null ? Collections.<String, Object>emptyMap() : config;
        this.operation = operation;
        this.clock = clock;
        this.state = state;
        this.emitter = emitter;
        this.send = send;
        this.sdk = sdk;
        this.timeoutMs = timeoutMs == null ? OptionalLong.empty() : timeoutMs;
    }

    public Context(Map<String, Object> config, OperationInfo operation, Clock clock, State state, Emitter emitter, Next send, SdkInfo sdk) {
        this(config, operation, clock, state, emitter, send, sdk, OptionalLong.empty());
    }

    /** The timeout of each attempt of this call (the call's, else the client's), empty when there is none. */
    public OptionalLong timeoutMs() {
        return timeoutMs;
    }

    public Context(Map<String, Object> config, OperationInfo operation, Clock clock, State state, Emitter emitter, Next send) {
        this(config, operation, clock, state, emitter, send, SdkInfo.UNKNOWN);
    }

    /** Which generated SDK this runs in. */
    public SdkInfo sdk() {
        return sdk;
    }

    /** The middleware's configuration by field name, e.g. config().get("apiKey"). Absent optional values are null. */
    public Map<String, Object> config() {
        return config;
    }

    public OperationInfo operation() {
        return operation;
    }

    public Clock clock() {
        return clock;
    }

    public State state() {
        return state;
    }

    public void emit(String name, Map<String, Object> fields) {
        emitter.emit(name, fields);
    }

    /** Sends a request straight to the transport, skipping the middleware chain, e.g. to fetch a token. */
    public HttpResponse send(HttpRequest request) {
        return send.call(request);
    }

    public HttpRequest request(String method, String url) {
        return new HttpRequest(method, url);
    }

    public Context withConfig(Map<String, Object> newConfig) {
        return new Context(newConfig, operation, clock, state, emitter, send, sdk, timeoutMs);
    }

    /** The operation, not the configuration: it holds secrets such as API keys. */
    @Override
    public String toString() {
        return "Context{operation=" + (operation == null ? null : operation.name()) + ", config=" + Headers.REDACTED + "}";
    }
}

// @end
