// sdkloom Java kit: an HTTP request value.
package dev.sdkloom.runtime;

import java.util.AbstractMap;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.Objects;

// @block       http.request
// @summary     An immutable HTTP request whose header names are matched case-insensitively.
// @versions    >=8
// @source      [1] https://www.rfc-editor.org/rfc/rfc9110#section-5.1
// @quote       [1] "Field names are case-insensitive"
// @retrieved   2026-12-05
// @tests       tests/dev/sdkloom/runtime/HttpTest.java
// @requirement SDKL-HTTP-001
public final class HttpRequest {
    private final String method;
    private final String url;
    private final List<Map.Entry<String, String>> headers;
    private final byte[] body;

    public HttpRequest(String method, String url, List<Map.Entry<String, String>> headers, byte[] body) {
        this.method = Objects.requireNonNull(method, "method");
        this.url = Objects.requireNonNull(url, "url");
        this.headers = Collections.unmodifiableList(new ArrayList<>(headers));
        this.body = body == null ? null : body.clone();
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

    /** The body, or null when there is none. */
    public byte[] body() {
        return body == null ? null : body.clone();
    }

    /** The value of a header, or null; the name is matched case-insensitively. */
    public String header(String name) {
        return Headers.find(headers, name);
    }

    public HttpRequest withHeader(String name, String value) {
        List<Map.Entry<String, String>> next = Headers.without(headers, name);
        next.add(new AbstractMap.SimpleImmutableEntry<>(name, value));
        return new HttpRequest(method, url, next, body);
    }

    public HttpRequest withoutHeader(String name) {
        return new HttpRequest(method, url, Headers.without(headers, name), body);
    }

    public HttpRequest withUrl(String newUrl) {
        return new HttpRequest(method, newUrl, headers, body);
    }

    public HttpRequest withBody(byte[] newBody) {
        return new HttpRequest(method, url, headers, newBody);
    }

    /** The body as UTF-8 text, "" without one. */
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
