// sdkloom Java kit: case-insensitive header lookup shared by requests and responses.
package dev.sdkloom.runtime;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;

// @block       http.headers
// @summary     Finds and removes header fields by name, ignoring case.
// @versions    >=11
// @source      [1] https://www.rfc-editor.org/rfc/rfc9110#section-5.1
// @quote       [1] "Field names are case-insensitive"
// @retrieved   2026-12-05
// @tests       tests/dev/sdkloom/runtime/HttpTest.java
// @requirement SDKL-HTTP-001
final class Headers {
    private Headers() {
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
