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
// @summary     The Java 8 transport, built on HttpURLConnection with the same contract as transport.jdk: timeouts, an optional proxy and TLS context, redirects not followed, non-2xx responses returned with their body. PATCH, which HttpURLConnection refuses, is set through reflection where the JVM allows it.
// @versions    >=8
// @source      [1] https://docs.oracle.com/javase/8/docs/api/java/net/HttpURLConnection.html
// @quote       [1] "Returns the error stream if the connection failed but the server sent useful data nonetheless."
// @quote       [1] "GET POST HEAD OPTIONS PUT DELETE TRACE are legal, subject to protocol restrictions."
// @source      [2] https://docs.oracle.com/javase/8/docs/api/java/net/URLConnection.html
// @quote       [2] "If the timeout expires before the connection can be established, a java.net.SocketTimeoutException is raised."
// @retrieved   2026-12-05
// @tests       tests/dev/sdkloom/runtime/UrlConnectionTransportTest.java
// @requirement SDKL-HTTP-004
public final class UrlConnectionTransport implements Transport {
    /** Headers the connection sets itself; the same set transport.jdk leaves out. */
    private static final Set<String> RESTRICTED = new HashSet<>(Arrays.asList("connection", "content-length", "expect", "host", "upgrade"));
    private static final int CHUNK = 8192;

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
        try {
            HttpURLConnection connection = open(URI.create(request.url()));
            try {
                return exchange(connection, request, options);
            } finally {
                connection.disconnect();
            }
        } catch (SocketTimeoutException error) {
            throw new TransportException("timeout", error);
        } catch (IOException error) {
            throw new TransportException("network", error);
        }
    }

    private HttpURLConnection open(URI uri) throws IOException {
        URL url = uri.toURL();
        Proxy chosen = proxy == null ? Proxy.NO_PROXY : first(proxy.select(uri));
        HttpURLConnection connection = (HttpURLConnection) url.openConnection(chosen);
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
        byte[] body = request.body();
        if (body != null) {
            connection.setDoOutput(true);
            connection.setFixedLengthStreamingMode(body.length);
            try (OutputStream out = connection.getOutputStream()) {
                out.write(body);
            }
        }
        int status = connection.getResponseCode();
        return new HttpResponse(status, headers(connection), readBody(connection, status));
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

    private static byte[] readBody(HttpURLConnection connection, int status) throws IOException {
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
            return out.toByteArray();
        }
    }
}
// @end
