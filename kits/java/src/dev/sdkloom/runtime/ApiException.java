// sdkloom Java kit: the error for a non-2xx response.
package dev.sdkloom.runtime;

// @block       errors.api_error
// @summary     The error for a non-2xx response; carries status, decoded body and request id (x-request-id, request-id or x-amzn-requestid, also in its message), and marks 408, 429 and 5xx as retryable.
// @versions    >=8
// @source      [1] https://www.rfc-editor.org/rfc/rfc9110#section-15.5
// @quote       [1] "The 4xx (Client Error) class of status code indicates that the client seems to have erred."
// @source      [2] https://www.rfc-editor.org/rfc/rfc9110#section-15.6
// @quote       [2] "The 5xx (Server Error) class of status code indicates that the server is aware that it has erred or is incapable of performing the requested method."
// @retrieved   2026-12-05
// @tests       tests/dev/sdkloom/runtime/ClientTest.java
// @requirement SDKL-ERR-001
// @requirement SDKL-ERR-002
// @requirement SDKL-ERR-004
public class ApiException extends RuntimeException {
    private static final long serialVersionUID = 1L;
    private static final int REQUEST_TIMEOUT = 408;
    private static final int TOO_MANY_REQUESTS = 429;
    private static final int FIRST_SERVER_ERROR = 500;

    private final String name;
    private final int status;
    private final transient Object body;
    private final transient HttpResponse response;

    public ApiException(int status, Object body, HttpResponse response, String name) {
        super(describe(name, status, response));
        this.name = name;
        this.status = status;
        this.body = body;
        this.response = response;
    }

    public ApiException(int status, Object body, HttpResponse response) {
        this(status, body, response, "ApiError");
    }

    /** "NotFound: HTTP 404 (request id r1)"; without a request id "NotFound: HTTP 404". */
    private static String describe(String name, int status, HttpResponse response) {
        String requestId = Observe.requestIdOf(response);
        return name + ": HTTP " + status + (requestId == null ? "" : " (request id " + requestId + ")");
    }

    /** The error name from the SDK definition, e.g. "PaymentNotFound"; "ApiError" for undeclared statuses. */
    public String name() {
        return name;
    }

    public int status() {
        return status;
    }

    /** The decoded JSON body, the body text when it is not JSON, or null. */
    public Object body() {
        return body;
    }

    public HttpResponse response() {
        return response;
    }

    public String requestId() {
        return Observe.requestIdOf(response);
    }

    /** True for 408, 429 and 5xx: sending the same request again may succeed. */
    public boolean retryable() {
        return retryableStatus(status);
    }

    /** Whether a response with this status is worth repeating: 408, 429 and 500 to 599. */
    public static boolean retryableStatus(int status) {
        return status == REQUEST_TIMEOUT || status == TOO_MANY_REQUESTS || (status >= FIRST_SERVER_ERROR && status <= 599);
    }
}
// @end
