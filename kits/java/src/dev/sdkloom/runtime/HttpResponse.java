// sdkloom Java kit: an HTTP response value.
package dev.sdkloom.runtime;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;

// @block       http.response
// @summary     A received HTTP response whose body can be read as bytes, text or JSON any number of times.
// @versions    >=11
// @source      [1] https://www.rfc-editor.org/rfc/rfc8259#section-2
// @quote       [1] "A JSON text is a sequence of tokens."
// @retrieved   2026-12-05
// @tests       tests/dev/sdkloom/runtime/HttpTest.java
// @requirement SDKL-HTTP-003
public final class HttpResponse {
    private final int status;
    private final List<Map.Entry<String, String>> headers;
    private final byte[] body;

    public HttpResponse(int status, List<Map.Entry<String, String>> headers, byte[] body) {
        this.status = status;
        this.headers = Collections.unmodifiableList(new ArrayList<>(headers));
        this.body = body == null ? new byte[0] : body.clone();
    }

    public int status() {
        return status;
    }

    public List<Map.Entry<String, String>> headers() {
        return headers;
    }

    public byte[] body() {
        return body.clone();
    }

    public String header(String name) {
        return Headers.find(headers, name);
    }

    public String text() {
        return new String(body, StandardCharsets.UTF_8);
    }

    /** The body parsed as JSON, or null for an empty body. Throws DecodeException for invalid JSON. */
    public Object json() {
        String text = text();
        return text.isEmpty() ? null : Json.parse(text);
    }
}
// @end
