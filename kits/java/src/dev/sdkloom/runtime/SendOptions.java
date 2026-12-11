// sdkloom Java kit: per-request transport options.
package dev.sdkloom.runtime;

// @block       transport.options
// @summary     Per-request transport options: the timeout in milliseconds, or null for none, and whether to hand a successful body over as it arrives (event streams and stream results).
// @versions    >=8
// @source      [1] https://docs.oracle.com/en/java/javase/11/docs/api/java.net.http/java/net/http/HttpClient.html
// @quote       [1] "An HttpClient can be used to send requests and retrieve their responses."
// @retrieved   2026-12-05
// @tests       tests/dev/sdkloom/runtime/JdkTransportTest.java
// @requirement SDKL-HTTP-004
public final class SendOptions {
    private final Long timeoutMs;
    private final boolean stream;

    public SendOptions(Long timeoutMs) {
        this(timeoutMs, false);
    }

    /** For a stream the timeout bounds the wait for the headers (and, with URLConnection, each read). */
    public SendOptions(Long timeoutMs, boolean stream) {
        this.timeoutMs = timeoutMs;
        this.stream = stream;
    }

    public Long timeoutMs() {
        return timeoutMs;
    }

    public boolean stream() {
        return stream;
    }
}
// @end
