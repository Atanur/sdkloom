// sdkloom Java kit: a result together with its HTTP response.
package dev.sdkloom.runtime;

// @block       client.raw_result
// @summary     The decoded result of a call together with the HTTP response it came from.
// @versions    >=11
// @source      [1] https://www.rfc-editor.org/rfc/rfc9110#section-15.5
// @quote       [1] "The 4xx (Client Error) class of status code indicates that the client seems to have erred."
// @source      [2] https://www.rfc-editor.org/rfc/rfc9110#section-15.6
// @quote       [2] "The 5xx (Server Error) class of status code indicates that the server is aware that it has erred or is incapable of performing the requested method."
// @retrieved   2026-12-05
// @tests       tests/dev/sdkloom/runtime/ClientTest.java
// @requirement SDKL-ERR-001
public final class RawResult<T> {
    private final T data;
    private final HttpResponse response;

    public RawResult(T data, HttpResponse response) {
        this.data = data;
        this.response = response;
    }

    public T data() {
        return data;
    }

    public HttpResponse response() {
        return response;
    }
}
// @end
