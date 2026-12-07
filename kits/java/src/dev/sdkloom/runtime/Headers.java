// sdkloom Java kit: case-insensitive header lookup shared by requests and responses.
package dev.sdkloom.runtime;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;

// @block       http.headers
// @summary     Finds and removes header fields by name, ignoring case.
// @versions    >=8
// @source      [1] https://www.rfc-editor.org/rfc/rfc9110#section-5.1
// @quote       [1] "Field names are case-insensitive"
// @retrieved   2026-12-05
// @tests       tests/dev/sdkloom/runtime/HttpTest.java
// @requirement SDKL-HTTP-001
public final class Headers {
    /** Written in place of a secret value by the toString methods of the kit and of generated models. */
    public static final String REDACTED = "[REDACTED]";

    private Headers() {
    }

    /** True for the headers that carry credentials: Authorization, Cookie, Set-Cookie, Proxy-Authorization and X-Api-Key, in any case. */
    public static boolean isSensitive(String name) {
        String key = name.toLowerCase(Locale.ROOT);
        return key.equals("authorization") || key.equals("cookie") || key.equals("set-cookie") || key.equals("proxy-authorization") || key.equals("x-api-key");
    }

    /** The headers as text, name: value, with the value of every credential header replaced by [REDACTED]. */
    public static String describe(List<Map.Entry<String, String>> headers) {
        StringBuilder out = new StringBuilder("[");
        for (Map.Entry<String, String> header : headers) {
            if (out.length() > 1) {
                out.append(", ");
            }
            out.append(header.getKey()).append(": ").append(isSensitive(header.getKey()) ? REDACTED : header.getValue());
        }
        return out.append(']').toString();
    }

    static String find(List<Map.Entry<String, String>> headers, String name) {
        String key = name.toLowerCase(Locale.ROOT);
        for (Map.Entry<String, String> header : headers) {
            if (header.getKey().toLowerCase(Locale.ROOT).equals(key)) {
                return header.getValue();
            }
        }
        return null;
    }

    static List<Map.Entry<String, String>> without(List<Map.Entry<String, String>> headers, String name) {
        String key = name.toLowerCase(Locale.ROOT);
        List<Map.Entry<String, String>> kept = new ArrayList<>();
        for (Map.Entry<String, String> header : headers) {
            if (!header.getKey().toLowerCase(Locale.ROOT).equals(key)) {
                kept.add(header);
            }
        }
        return kept;
    }
}
// @end
