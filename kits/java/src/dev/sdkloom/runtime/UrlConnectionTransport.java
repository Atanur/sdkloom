// sdkloom Java kit: the default transport of the Java 8 variant, built on java.net.HttpURLConnection.
package dev.sdkloom.runtime;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.lang.reflect.Field;
import java.net.HttpURLConnection;
import java.net.ProtocolException;
import java.net.Proxy;
import java.net.ProxySelector;
import java.net.SocketTimeoutException;
import java.net.URI;
import java.net.URL;
import java.util.AbstractMap;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLContext;

// @block       transport.urlconnection
// @summary     The Java 8 transport, built on HttpURLConnection with the same contract as transport.jdk: timeouts, an optional proxy (the system proxy settings otherwise) and TLS context, redirects not followed, non-2xx responses returned with their body, a body shorter than its Content-Length a network error, Content-Length: 0 for an empty POST, PUT or PATCH. Differences that remain: PATCH is set through reflection where the JVM allows it; a GET or HEAD body is refused; HttpURLConnection drops some headers (Origin, Via, Keep-Alive, Transfer-Encoding) unless the application sets sun.net.http.allowRestrictedHeaders; the timeout applies to connecting and to each read rather than to the whole response. A streamed request body is sent with chunked transfer coding as it is read, and a successful body is handed over as it arrives when the caller asks for a stream; neither is collected in memory.
// @versions    >=8
// @source      [1] https://docs.oracle.com/javase/8/docs/api/java/net/HttpURLConnection.html
// @quote       [1] "Returns the error stream if the connection failed but the server sent useful data nonetheless."
// @quote       [1] "GET POST HEAD OPTIONS PUT DELETE TRACE are legal, subject to protocol restrictions."
// @source      [2] https://docs.oracle.com/javase/8/docs/api/java/net/URLConnection.html
// @quote       [2] "If the timeout expires before the connection can be established, a java.net.SocketTimeoutException is raised."
// @quote       [1] "This method is used to enable streaming of a HTTP request body without internal buffering, when the content length is not known in advance."
// @retrieved   2026-12-11
// @tests       tests/dev/sdkloom/runtime/UrlConnectionTransportTest.java
// @tests       tests/dev/sdkloom/runtime/TransportContract.java
// @requirement SDKL-HTTP-004
// @requirement SDKL-HTTP-014
public final class UrlConnectionTransport implements Transport {
    /** Headers the connection sets itself; the same set transport.jdk leaves out. */
    private static final Set<String> RESTRICTED = new HashSet<>(Arrays.asList("connection", "content-length", "expect", "host", "upgrade"));
    private static final int CHUNK = 8192;
    private static final Set<String> BODY_METHODS = new HashSet<>(Arrays.asList("POST", "PUT", "PATCH"));

    private final ProxySelector proxy;
    private final SSLContext sslContext;

    public UrlConnectionTransport(ProxySelector proxy, SSLContext sslContext) {
        this.proxy = proxy;
        this.sslContext = sslContext;
    }

    public UrlConnectionTransport() {
        this(null, null);
    }

    @Override
    public HttpResponse send(HttpRequest request, SendOptions options) {
        HttpURLConnection connection = null;
        try {
            connection = open(URI.create(request.url()));
            // Bodies are read to the end and closed, so the connection goes back to the keep-alive pool.
            return exchange(connection, request, options);
        } catch (SocketTimeoutException error) {
            disconnect(connection);
            throw new TransportException("timeout", error);
        } catch (IOException error) {
            disconnect(connection);
            throw new TransportException("network", error);
        }
    }

    private static void disconnect(HttpURLConnection connection) {
        if (connection != null) {
            connection.disconnect();
        }
    }

    private HttpURLConnection open(URI uri) throws IOException {
        URL url = uri.toURL();
        // Without a selector, like HttpClient: the default one, which follows http.proxyHost and friends.
        HttpURLConnection connection = (HttpURLConnection) (proxy == null ? url.openConnection() : url.openConnection(first(proxy.select(uri))));
        if (sslContext != null && connection instanceof HttpsURLConnection) {
            ((HttpsURLConnection) connection).setSSLSocketFactory(sslContext.getSocketFactory());
        }
        connection.setInstanceFollowRedirects(false);
        connection.setUseCaches(false);
        return connection;
    }

    private static Proxy first(List<Proxy> proxies) {
        return proxies == null || proxies.isEmpty() ? Proxy.NO_PROXY : proxies.get(0);
    }

    private static HttpResponse exchange(HttpURLConnection connection, HttpRequest request, SendOptions options) throws IOException {
        setMethod(connection, request.method());
        for (Map.Entry<String, String> header : request.headers()) {
            if (!RESTRICTED.contains(header.getKey().toLowerCase(Locale.ROOT))) {
                connection.addRequestProperty(header.getKey(), header.getValue());
            }
        }
        if (options != null && options.timeoutMs() != null) {
            int timeout = (int) Math.max(1, Math.min(Integer.MAX_VALUE, options.timeoutMs()));
            connection.setConnectTimeout(timeout);
            connection.setReadTimeout(timeout);
        }
        boolean bodyless = "GET".equals(request.method()) || "HEAD".equals(request.method());
        if (request.streamed()) {
            if (bodyless) {
                throw new ProtocolException("HttpURLConnection cannot send a body with " + request.method() + "; use the Java 11+ package");
            }
            sendStream(connection, request.bodyStream());
            return receive(connection, options, request.method());
        }
        byte[] body = request.body();
        if (body != null && bodyless) {
            // HttpURLConnection would quietly turn the request into a POST.
            throw new ProtocolException("HttpURLConnection cannot send a body with " + request.method() + "; use the Java 11+ package");
        }
        if (body == null && BODY_METHODS.contains(request.method())) {
            // java.net.http sends Content-Length: 0 here; some servers answer 411 without it.
            body = new byte[0];
        }
        if (body != null) {
            connection.setDoOutput(true);
            connection.setFixedLengthStreamingMode(body.length);
            try (OutputStream out = connection.getOutputStream()) {
                out.write(body);
            }
        }
        return receive(connection, options, request.method());
    }

    /** Sends the body with chunked transfer coding as it is read, a chunk at a time; it is never collected. */
    private static void sendStream(HttpURLConnection connection, InputStream body) throws IOException {
        connection.setDoOutput(true);
        connection.setChunkedStreamingMode(CHUNK);
        try (InputStream in = body; OutputStream out = connection.getOutputStream()) {
            byte[] chunk = new byte[CHUNK];
            for (int read = in.read(chunk); read != -1; read = in.read(chunk)) {
                out.write(chunk, 0, read);
            }
        }
    }

    private static HttpResponse receive(HttpURLConnection connection, SendOptions options, String method) throws IOException {
        int status = connection.getResponseCode();
        if (options != null && options.stream() && status >= 200 && status <= 299) {
            // Handed over unread; the read timeout still bounds each wait for more of the body.
            return new HttpResponse(status, headers(connection), new byte[0], connection.getInputStream());
        }
        return new HttpResponse(status, headers(connection), readBody(connection, status, "HEAD".equals(method)));
    }

    /** HttpURLConnection refuses PATCH; on JVMs that still allow it, the method field is set directly. */
    private static void setMethod(HttpURLConnection connection, String method) throws ProtocolException {
        try {
            connection.setRequestMethod(method);
        } catch (ProtocolException refused) {
            try {
                Field field = HttpURLConnection.class.getDeclaredField("method");
                field.setAccessible(true);
                field.set(connection, method);
                Object inner = delegate(connection);
                if (inner instanceof HttpURLConnection) {
                    field.set(inner, method);
                }
            } catch (ReflectiveOperationException | RuntimeException blocked) {
                ProtocolException error = new ProtocolException(method + " is not supported by HttpURLConnection on this JVM; use the Java 11+ package");
                error.initCause(blocked);
                throw error;
            }
        }
    }

    /** HTTPS connections wrap the HttpURLConnection that actually sends the request. */
    private static Object delegate(HttpURLConnection connection) throws IllegalAccessException {
        for (Class<?> type = connection.getClass(); type != null; type = type.getSuperclass()) {
            try {
                Field field = type.getDeclaredField("delegate");
                field.setAccessible(true);
                return field.get(connection);
            } catch (NoSuchFieldException absent) {
                // Not declared here; look in the superclass.
            }
        }
        return null;
    }

    private static List<Map.Entry<String, String>> headers(HttpURLConnection connection) {
        List<Map.Entry<String, String>> headers = new ArrayList<>();
        for (Map.Entry<String, List<String>> field : connection.getHeaderFields().entrySet()) {
            // The null key holds the status line.
            if (field.getKey() == null) {
                continue;
            }
            for (String value : field.getValue()) {
                headers.add(new AbstractMap.SimpleImmutableEntry<>(field.getKey().toLowerCase(Locale.ROOT), value));
            }
        }
        return headers;
    }

    /** The body to its end; one shorter than its Content-Length (HttpURLConnection reports no error for that) is an IOException, so a cut connection is a network failure. */
    private static byte[] readBody(HttpURLConnection connection, int status, boolean head) throws IOException {
        InputStream stream = status >= HttpURLConnection.HTTP_BAD_REQUEST ? connection.getErrorStream() : connection.getInputStream();
        if (stream == null) {
            return new byte[0];
        }
        try (InputStream in = stream) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] chunk = new byte[CHUNK];
            for (int read = in.read(chunk); read != -1; read = in.read(chunk)) {
                out.write(chunk, 0, read);
            }
            long announced = head || status == HttpURLConnection.HTTP_NO_CONTENT || status == HttpURLConnection.HTTP_NOT_MODIFIED ? -1L : connection.getContentLengthLong();
            if (announced >= 0 && out.size() < announced) {
                throw new IOException("the body ended after " + out.size() + " of " + announced + " bytes");
            }
            return out.toByteArray();
        }
    }
}
// @end
