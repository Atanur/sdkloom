// sdkloom Java kit: the default transport, built on java.net.http.
package dev.sdkloom.runtime;

import java.io.IOException;
import java.io.InputStream;
import java.net.ProxySelector;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpTimeoutException;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import javax.net.ssl.SSLContext;

// @block       transport.jdk
// @summary     The default transport, built on java.net.http.HttpClient with timeouts, an optional proxy and an optional TLS context. Non-2xx responses are returned, not thrown. A streamed request body is sent as it is read (chunked, its length unknown) and a successful body is handed over as it arrives when the caller asks for a stream; neither is collected in memory.
// @versions    >=11
// @source      [1] https://docs.oracle.com/en/java/javase/11/docs/api/java.net.http/java/net/http/HttpClient.html
// @quote       [1] "Once built, an HttpClient is immutable, and can be used to send multiple requests."
// @source      [2] https://docs.oracle.com/en/java/javase/11/docs/api/java.net.http/java/net/http/HttpRequest.Builder.html
// @quote       [2] "If the response is not received within the specified timeout then an HttpTimeoutException is thrown from HttpClient::send"
// @source      [3] https://docs.oracle.com/en/java/javase/11/docs/api/java.net.http/java/net/http/HttpRequest.BodyPublishers.html
// @quote       [3] "A request body publisher that takes data from an InputStream."
// @retrieved   2026-12-11
// @tests       tests/dev/sdkloom/runtime/JdkTransportTest.java
// @tests       tests/dev/sdkloom/runtime/TransportContract.java
// @requirement SDKL-HTTP-004
// @requirement SDKL-HTTP-014
// @requirement SDKL-HTTP-016
// @requirement SDKL-LIFE-001
public final class JdkTransport implements Transport {
    /** Headers java.net.http sets itself and refuses to take from callers. */
    private static final Set<String> RESTRICTED = Set.of("connection", "content-length", "expect", "host", "upgrade");

    private final HttpClient client;

    public JdkTransport(ProxySelector proxy, SSLContext sslContext) {
        HttpClient.Builder builder = HttpClient.newBuilder().followRedirects(HttpClient.Redirect.NEVER);
        if (proxy != null) {
            builder.proxy(proxy);
        }
        if (sslContext != null) {
            builder.sslContext(sslContext);
        }
        this.client = builder.build();
    }

    public JdkTransport() {
        this(null, null);
    }

    private static List<Map.Entry<String, String>> headersOf(java.net.http.HttpResponse<?> response) {
        List<Map.Entry<String, String>> headers = new ArrayList<>();
        response.headers().map().forEach((name, values) -> values.forEach((value) -> headers.add(Map.entry(name, value))));
        return headers;
    }

    private static java.net.http.HttpRequest.BodyPublisher publisher(HttpRequest request) {
        if (request.streamed()) {
            // Read as it is sent, never collected; taken now so a second send of the same body fails here.
            InputStream body = request.bodyStream();
            return java.net.http.HttpRequest.BodyPublishers.ofInputStream(() -> body);
        }
        byte[] body = request.body();
        return body == null ? java.net.http.HttpRequest.BodyPublishers.noBody() : java.net.http.HttpRequest.BodyPublishers.ofByteArray(body);
    }

    @Override
    public HttpResponse send(HttpRequest request, SendOptions options) {
        URI uri = URI.create(request.url());
        java.net.http.HttpRequest.Builder builder = java.net.http.HttpRequest.newBuilder(uri);
        builder.method(request.method(), publisher(request));
        if ("http".equalsIgnoreCase(uri.getScheme())) {
            builder.version(HttpClient.Version.HTTP_1_1);
        }
        for (Map.Entry<String, String> header : request.headers()) {
            if (!RESTRICTED.contains(header.getKey().toLowerCase(Locale.ROOT))) {
                builder.header(header.getKey(), header.getValue());
            }
        }
        if (options != null && options.timeoutMs() != null) {
            builder.timeout(Duration.ofMillis(options.timeoutMs()));
        }
        try {
            if (options != null && options.stream()) {
                java.net.http.HttpResponse<InputStream> response = client.send(builder.build(), java.net.http.HttpResponse.BodyHandlers.ofInputStream());
                List<Map.Entry<String, String>> headers = headersOf(response);
                if (response.statusCode() >= 200 && response.statusCode() <= 299) {
                    return new HttpResponse(response.statusCode(), headers, new byte[0], response.body());
                }
                try (InputStream errorBody = response.body()) {
                    return new HttpResponse(response.statusCode(), headers, errorBody.readAllBytes());
                }
            }
            java.net.http.HttpResponse<byte[]> response = client.send(builder.build(), java.net.http.HttpResponse.BodyHandlers.ofByteArray());
            return new HttpResponse(response.statusCode(), headersOf(response), response.body());
        } catch (HttpTimeoutException error) {
            throw new TransportException("timeout", error);
        } catch (IOException error) {
            throw new TransportException("network", error);
        } catch (InterruptedException error) {
            Thread.currentThread().interrupt();
            throw TransportException.cancelled(error);
        }
    }

    /**
     * Closes the HttpClient where the JDK can (21 and later); before that it does nothing, and the pool is released with the client.
     * The kit compiles for Java 11, so close() is looked up by name instead of called.
     */
    @Override
    public void close() {
        try {
            client.getClass().getMethod("close").invoke(client);
        } catch (ReflectiveOperationException | RuntimeException absent) {
            // Java 11 to 20: HttpClient is not closeable.
        }
    }
}
// @end
