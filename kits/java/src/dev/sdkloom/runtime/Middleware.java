// sdkloom Java kit: a middleware function.
package dev.sdkloom.runtime;

// @block       pipeline.middleware
// @summary     A middleware: (request, next, ctx) -> response. It may change the request, call next zero or more times, or answer itself.
// @versions    >=11
// @source      [1] https://www.rfc-editor.org/rfc/rfc9110#section-15.5
// @quote       [1] "The 4xx (Client Error) class of status code indicates that the client seems to have erred."
// @retrieved   2026-12-05
// @tests       tests/dev/sdkloom/runtime/ClientTest.java
// @requirement SDKL-PIPE-001
@FunctionalInterface
public interface Middleware {
    HttpResponse handle(HttpRequest request, Next next, Context ctx);
}
// @end
