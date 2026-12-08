// sdkloom Java kit: application/x-www-form-urlencoded request bodies.
package dev.sdkloom.runtime;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;

// @block       http.form
// @summary     Encodes a model as an application/x-www-form-urlencoded body: fields under their wire names sorted by name, each as name=value percent-encoded like a query string, a list repeating its name, absent and null fields left out.
// @versions    >=8
// @source      [1] https://url.spec.whatwg.org/#concept-urlencoded-serializer
// @quote       [1] "The application/x-www-form-urlencoded serializer, given tuples (a list of name-value tuples) and encoding (an encoding) with default UTF-8, runs these steps."
// @source      [2] https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/net/URLEncoder.html
// @quote       [2] "Utility class for HTML form encoding."
// @retrieved   2026-12-08
// @tests       tests/dev/sdkloom/runtime/FormTest.java
// @requirement SDKL-HTTP-007
public final class Form {
    /** The Content-Type of a form body. */
    public static final String TYPE = "application/x-www-form-urlencoded";

    private Form() {
    }

    /** The form body for a model (or the map of its JSON form). */
    public static byte[] encode(Object value) {
        Object plain = value instanceof JsonValue ? ((JsonValue) value).toJson() : value;
        if (!(plain instanceof Map)) {
            throw new ArgumentException("a form body must be an object");
        }
        Map<String, Object> sorted = new TreeMap<>();
        for (Map.Entry<?, ?> entry : ((Map<?, ?>) plain).entrySet()) {
            sorted.put(String.valueOf(entry.getKey()), entry.getValue());
        }
        List<String> pairs = new ArrayList<>();
        for (Map.Entry<String, Object> field : sorted.entrySet()) {
            if (field.getValue() == null) {
                continue;
            }
            List<?> items = field.getValue() instanceof List ? (List<?>) field.getValue() : java.util.Collections.singletonList(field.getValue());
            for (Object item : items) {
                if (item instanceof Map || item instanceof List) {
                    throw new ArgumentException("form field " + field.getKey() + " must be text, a number, a bool or a list of them");
                }
                if (item != null) {
                    pairs.add(Urls.form(field.getKey()) + "=" + Urls.form(Urls.scalar(item)));
                }
            }
        }
        return String.join("&", pairs).getBytes(StandardCharsets.UTF_8);
    }
}
// @end
