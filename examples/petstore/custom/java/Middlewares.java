// Native Java implementations of the middleware in sdk/index.ts.

final class Middlewares {
    private Middlewares() {
    }

    static HttpResponse bearer(HttpRequest request, Next next, Context ctx) {
        return next.call(request.withHeader("authorization", "Bearer " + ctx.config().get("apiKey")));
    }
}
