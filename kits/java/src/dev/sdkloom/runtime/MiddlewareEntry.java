// sdkloom Java kit: a middleware bound to its configuration.
package dev.sdkloom.runtime;

import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.Map;

// @block       pipeline.entry
// @summary     A named middleware bound to its configuration, ready to run for any operation.
// @versions    >=8
// @source      [1] https://www.rfc-editor.org/rfc/rfc9110#section-15.5
// @quote       [1] "The 4xx (Client Error) class of status code indicates that the client seems to have erred."
// @retrieved   2026-12-05
// @tests       tests/dev/sdkloom/runtime/ClientTest.java
// @requirement SDKL-PIPE-001
public final class MiddlewareEntry {
    private final String name;
    private final Middleware middleware;
    private final Map<String, Object> config;

    private MiddlewareEntry(String name, Middleware middleware, Map<String, Object> config) {
        this.name = name;
        this.middleware = middleware;
        this.config = config;
    }

    public static MiddlewareEntry of(String name, Middleware middleware, Map<String, Object> config) {
        return new MiddlewareEntry(name, middleware, Collections.unmodifiableMap(new LinkedHashMap<>(config)));
    }

    public static MiddlewareEntry of(String name, Middleware middleware) {
        return of(name, middleware, Collections.<String, Object>emptyMap());
    }

    public String name() {
        return name;
    }

    HttpResponse run(HttpRequest request, Next next, Context base) {
        return middleware.handle(request, next, base.withConfig(resolve()));
    }

    /** The config with each credential provider called, so the middleware reads plain text; the config itself is not changed. */
    private Map<String, Object> resolve() {
        Map<String, Object> resolved = null;
        for (Map.Entry<String, Object> item : config.entrySet()) {
            if (!(item.getValue() instanceof Credential)) {
                continue;
            }
            if (resolved == null) {
                resolved = new LinkedHashMap<>(config);
            }
            resolved.put(item.getKey(), ((Credential) item.getValue()).resolve(name, item.getKey()));
        }
        return resolved == null ? config : resolved;
    }
}
// @end
