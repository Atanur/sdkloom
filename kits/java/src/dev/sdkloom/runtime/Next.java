// sdkloom Java kit: the rest of the middleware chain.
package dev.sdkloom.runtime;

// @block       pipeline.next
// @summary     Calls the rest of the middleware chain and finally the transport; may be called zero or more times.
// @versions    >=11
// @source      [1] https://www.rfc-editor.org/rfc/rfc9110#section-15.5
// @quote       [1] "The 4xx (Client Error) class of status code indicates that the client seems to have erred."
// @retrieved   2026-12-05
// @tests       tests/dev/sdkloom/runtime/ClientTest.java
// @requirement SDKL-PIPE-001
@FunctionalInterface
public interface Next {
    HttpResponse call(HttpRequest request);
}
// @end
