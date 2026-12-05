// sdkloom Java kit: what sends a request.
package dev.sdkloom.runtime;

// @block       transport.interface
// @summary     Sends one request and returns the response; non-2xx responses are returned, a missing response is a TransportException.
// @versions    >=8
// @source      [1] https://docs.oracle.com/en/java/javase/11/docs/api/java.net.http/java/net/http/HttpClient.html
// @quote       [1] "An HttpClient can be used to send requests and retrieve their responses."
// @retrieved   2026-12-05
// @tests       tests/dev/sdkloom/runtime/JdkTransportTest.java
// @requirement SDKL-HTTP-004
@FunctionalInterface
public interface Transport {
    HttpResponse send(HttpRequest request, SendOptions options);
}
// @end
