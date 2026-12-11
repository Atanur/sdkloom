// sdkloom Java kit: an HTTP request value.
package dev.sdkloom.runtime;

import java.io.ByteArrayInputStream;
import java.io.InputStream;
import java.util.AbstractMap;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.concurrent.atomic.AtomicBoolean;

// @block       http.request
// @summary     An immutable HTTP request whose header names are matched case-insensitively. Its body is bytes, or a stream that is sent as it is read and never collected in memory: the stream can be sent once, and its bytes cannot be read without consuming it.
// @versions    >=8
// @source      [1] https://www.rfc-editor.org/rfc/rfc9110#section-5.1
// @quote       [1] "Field names are case-insensitive"
// @source      [2] https://docs.oracle.com/javase/8/docs/api/java/io/InputStream.html
// @quote       [2] "This abstract class is the superclass of all classes representing an input stream of bytes."
// @retrieved   2026-12-11
// @tests       tests/dev/sdkloom/runtime/HttpTest.java
// @tests       tests/dev/sdkloom/runtime/TransportContract.java
// @requirement SDKL-HTTP-001
// @requirement SDKL-HTTP-014
public final class HttpRequest {
    private final String method;
    private final String url;
    private final List<Map.Entry<String, String>> headers;
    private final byte[] body;
    private final StreamBody stream;

    /** A body stream that can be taken once; copies of the request share it, so a resend fails instead of sending nothing. */
    private static final class StreamBody {
        private final InputStream input;
        private final AtomicBoolean taken = new AtomicBoolean();

        StreamBody(InputStream input) {
            this.input = input;
        }

        InputStream take() {
            if (taken.getAndSet(true)) {
                throw new IllegalStateException("a streamed request body can be sent once; it was already sent (a retry cannot resend it)");
            }
            return input;
        }
    }

    public HttpRequest(String method, String url, List<Map.Entry<String, String>> headers, byte[] body) {
        this(method, url, headers, body == null ? null : body.clone(), null);
    }

    private HttpRequest(String method, String url, List<Map.Entry<String, String>> headers, byte[] body, StreamBody stream) {
        this.method = Objects.requireNonNull(method, "method");
        this.url = Objects.requireNonNull(url, "url");
        this.headers = Collections.unmodifiableList(new ArrayList<>(headers));
        this.body = body;
        this.stream = stream;
    }

    /** A request whose body is sent as it is read from the stream, chunk by chunk, without collecting it first. */
    public static HttpRequest streaming(String method, String url, List<Map.Entry<String, String>> headers, InputStream body) {
        return new HttpRequest(method, url, headers, null, new StreamBody(Objects.requireNonNull(body, "body")));
    }

    public HttpRequest(String method, String url) {
        this(method, url, Collections.<Map.Entry<String, String>>emptyList(), null);
    }

    public String method() {
        return method;
    }

    public String url() {
        return url;
    }

    /** Headers in the order they were set. */
    public List<Map.Entry<String, String>> headers() {
        return headers;
    }

    /** The body, or null when there is none. A streamed body cannot be read without consuming it: it throws IllegalStateException. */
    public byte[] body() {
        if (stream != null) {
            throw new IllegalStateException("the request body is a stream; it cannot be read as bytes without consuming it");
        }
        return body == null ? null : body.clone();
    }

    /** Whether the body is a stream (sent as it is read) rather than bytes. */
    public boolean streamed() {
        return stream != null;
    }

    /**
     * The body to send: the stream of a streamed body, taken once (a second call throws IllegalStateException), the bytes as a
     * stream, or null without a body.
     */
    public InputStream bodyStream() {
        if (stream != null) {
            return stream.take();
        }
        return body == null ? null : new ByteArrayInputStream(body);
    }

    /** The value of a header, or null; the name is matched case-insensitively. */
    public String header(String name) {
        return Headers.find(headers, name);
    }

    public HttpRequest withHeader(String name, String value) {
        List<Map.Entry<String, String>> next = Headers.without(headers, name);
        next.add(new AbstractMap.SimpleImmutableEntry<>(name, value));
        return new HttpRequest(method, url, next, body, stream);
    }

    public HttpRequest withoutHeader(String name) {
        return new HttpRequest(method, url, Headers.without(headers, name), body, stream);
    }

    public HttpRequest withUrl(String newUrl) {
        return new HttpRequest(method, newUrl, headers, body, stream);
    }

    public HttpRequest withBody(byte[] newBody) {
        return new HttpRequest(method, url, headers, newBody);
    }

    /** A copy whose body is sent as it is read from the stream. */
    public HttpRequest withBodyStream(InputStream newBody) {
        return streaming(method, url, headers, newBody);
    }

    /** The body as UTF-8 text, "" without one; a streamed body throws IllegalStateException. */
    public String text() {
        byte[] current = body();
        return current == null ? "" : new String(current, java.nio.charset.StandardCharsets.UTF_8);
    }

    @Override
    public String toString() {
        return method + " " + url + " " + Headers.describe(headers);
    }
}
// @end
