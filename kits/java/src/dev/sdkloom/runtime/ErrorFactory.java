// sdkloom Java kit: creates the named error for a declared status.
package dev.sdkloom.runtime;

// @block       errors.factory
// @summary     Creates the error class an SDK definition declares for one status code.
// @versions    >=11
// @source      [1] https://www.rfc-editor.org/rfc/rfc9110#section-15.5
// @quote       [1] "The 4xx (Client Error) class of status code indicates that the client seems to have erred."
// @source      [2] https://www.rfc-editor.org/rfc/rfc9110#section-15.6
// @quote       [2] "The 5xx (Server Error) class of status code indicates that the server is aware that it has erred or is incapable of performing the requested method."
// @retrieved   2026-12-05
// @tests       tests/dev/sdkloom/runtime/ClientTest.java
// @requirement SDKL-ERR-001
@FunctionalInterface
public interface ErrorFactory {
    ApiException create(int status, Object body, HttpResponse response);
}
// @end
