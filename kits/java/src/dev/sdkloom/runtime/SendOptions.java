// sdkloom Java kit: per-request transport options.
package dev.sdkloom.runtime;

// @block       transport.options
// @summary     Per-request transport options: the timeout in milliseconds, or null for none.
// @versions    >=8
// @source      [1] https://docs.oracle.com/en/java/javase/11/docs/api/java.net.http/java/net/http/HttpClient.html
// @quote       [1] "An HttpClient can be used to send requests and retrieve their responses."
// @retrieved   2026-12-05
// @tests       tests/dev/sdkloom/runtime/JdkTransportTest.java
// @requirement SDKL-HTTP-004
public final class SendOptions {
    private final Long timeoutMs;

    public SendOptions(Long timeoutMs) {
        this.timeoutMs = timeoutMs;
    }

    public Long timeoutMs() {
        return timeoutMs;
    }
}
// @end
