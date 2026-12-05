// sdkloom Java kit: the error for a request that got no response.
package dev.sdkloom.runtime;

// @block       errors.transport_error
// @summary     The error for a request that got no HTTP response: a network failure or a timeout.
// @versions    >=8
// @source      [1] https://docs.oracle.com/en/java/javase/11/docs/api/java.net.http/java/net/http/HttpTimeoutException.html
// @quote       [1] "Thrown when a response is not received within a specified time period."
// @retrieved   2026-12-05
// @tests       tests/dev/sdkloom/runtime/JdkTransportTest.java
// @requirement SDKL-HTTP-004
public final class TransportException extends RuntimeException {
    private static final long serialVersionUID = 1L;
    private final String reason;

    public TransportException(String reason, Throwable cause) {
        super("request failed: " + reason, cause);
        this.reason = reason;
    }

    /** "timeout" or "network". */
    public String reason() {
        return reason;
    }

    public String name() {
        return "TransportError";
    }
}
// @end
