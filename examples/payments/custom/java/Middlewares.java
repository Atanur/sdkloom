// Native Java implementations of the middleware in sdk/index.ts.
// sdkloom copies this file into the generated package; keep the behaviour identical to the TypeScript version.

import java.util.LinkedHashMap;
import java.util.Map;

final class Middlewares {
    private Middlewares() {
    }

    static HttpResponse timing(HttpRequest request, Next next, Context ctx) {
        long start = ctx.clock().now();
        HttpResponse response = next.call(request);
        Map<String, Object> fields = new LinkedHashMap<>();
        fields.put("operation", ctx.operation().name());
        fields.put("status", response.status());
        fields.put("ms", ctx.clock().now() - start);
        ctx.emit("http.request", fields);
        return response;
    }

    static HttpResponse bearer(HttpRequest request, Next next, Context ctx) {
        return next.call(request.withHeader("authorization", "Bearer " + ctx.config().get("apiKey")));
    }

    static HttpResponse retry(HttpRequest request, Next next, Context ctx) {
        Object configured = ctx.config().get("maxRetries");
        long maxRetries = configured == null ? 2 : (Long) configured;
        HttpResponse response = next.call(request);
        for (int attempt = 1; attempt <= maxRetries && (response.status() == 429 || response.status() >= 500); attempt++) {
            ctx.clock().sleep(100L * (1L << (attempt - 1)));
            Map<String, Object> fields = new LinkedHashMap<>();
            fields.put("operation", ctx.operation().name());
            fields.put("attempt", attempt);
            fields.put("status", response.status());
            ctx.emit("retry", fields);
            response = next.call(request);
        }
        return response;
    }
}
