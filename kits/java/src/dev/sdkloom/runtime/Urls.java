// sdkloom Java kit: building request URLs.
package dev.sdkloom.runtime;

import java.io.UnsupportedEncodingException;
import java.math.BigDecimal;
import java.net.URLEncoder;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

// @block       http.url
// @summary     Builds a request URL: percent-encodes path parameters and appends query parameters in order, exactly like the TypeScript and Python kits. A path parameter of "." or ".." is refused with an ArgumentError: URL parsers read it as a step up the path, even percent-encoded. A {+name} placeholder (RFC 6570 reserved expansion, limited to "/") takes a value that spans segments, each encoded on its own.
// @versions    >=8
// @source      [1] https://www.rfc-editor.org/rfc/rfc3986#section-2.1
// @quote       [1] "A percent-encoding mechanism is used to represent a data octet in a component when that octet's corresponding character is outside the allowed set or is being used as a delimiter of, or within, the component."
// @source      [2] https://docs.oracle.com/en/java/javase/11/docs/api/java.base/java/net/URLEncoder.html
// @quote       [2] "The special characters ".", "-", "*", and "_" remain the same."
// @source      [3] https://www.rfc-editor.org/rfc/rfc3986#section-3.3
// @quote       [3] "also known as dot-segments, are defined for relative reference within the path name hierarchy."
// @source      [4] https://www.rfc-editor.org/rfc/rfc6570#section-3.2.3
// @quote       [4] "is identical to simple string expansion except that the substituted values may also contain pct-encoded triplets and characters in the reserved set."
// @retrieved   2026-12-05
// @tests       tests/dev/sdkloom/runtime/HttpTest.java
// @requirement SDKL-HTTP-002
public final class Urls {
    private static final Pattern PLACEHOLDER = Pattern.compile("\\{([^{}]+)\\}");

    private Urls() {
    }

    static String scalar(Object value) {
        if (value instanceof BigDecimal) {
            return ((BigDecimal) value).toPlainString();
        }
        if (value instanceof Double || value instanceof Float) {
            // String(number) as JavaScript writes it: 2 (not 2.0), 1e-7 (not 1.0E-7), the shortest digits.
            return Js.number(((Number) value).doubleValue());
        }
        return String.valueOf(value);
    }

    /** application/x-www-form-urlencoded as browsers write it: space is "+", "~" is encoded, "*" is not. */
    static String form(String text) {
        try {
            return URLEncoder.encode(text, "UTF-8");
        } catch (UnsupportedEncodingException error) {
            throw new IllegalStateException("UTF-8 is always supported", error);
        }
    }

    /** Like encodeURIComponent: also keeps ! ' ( ) ~ and writes space as %20. */
    static String pathSegment(String text) {
        return form(text)
            .replace("+", "%20")
            .replace("%21", "!")
            .replace("%27", "'")
            .replace("%28", "(")
            .replace("%29", ")")
            .replace("%7E", "~");
    }

    /**
     * A path parameter as one encoded segment. "." and ".." are refused: URL parsers treat them, even percent-encoded, as
     * steps up the path, so the request would reach another resource.
     */
    static String pathParameter(String name, String text) {
        if (".".equals(text) || "..".equals(text)) {
            throw new ArgumentException("path parameter " + name + " cannot be \"" + text + "\": a URL would read it as a step up the path");
        }
        return pathSegment(text);
    }

    public static String build(String base, String template, Map<String, ?> pathParams, List<Map.Entry<String, ?>> query) {
        Matcher matcher = PLACEHOLDER.matcher(template);
        StringBuffer path = new StringBuffer();
        while (matcher.find()) {
            // {+name} (RFC 6570 reserved expansion, limited to "/"): the value may span segments, each encoded on its own.
            boolean reserved = matcher.group(1).startsWith("+");
            String name = reserved ? matcher.group(1).substring(1) : matcher.group(1);
            if (!pathParams.containsKey(name) || pathParams.get(name) == null) {
                throw new ArgumentException("missing path parameter " + name);
            }
            String value = scalar(pathParams.get(name));
            String encoded;
            if (reserved) {
                List<String> segments = new ArrayList<>();
                for (String segment : value.split("/", -1)) {
                    segments.add(pathParameter(name, segment));
                }
                encoded = String.join("/", segments);
            } else {
                encoded = pathParameter(name, value);
            }
            matcher.appendReplacement(path, Matcher.quoteReplacement(encoded));
        }
        matcher.appendTail(path);

        List<String> pairs = new ArrayList<>();
        for (Map.Entry<String, ?> entry : query) {
            Object value = entry.getValue();
            if (value == null) {
                continue;
            }
            List<?> items = value instanceof List ? (List<?>) value : Collections.singletonList(value);
            for (Object item : items) {
                pairs.add(form(entry.getKey()) + "=" + form(scalar(item)));
            }
        }
        String trimmed = base.endsWith("/") ? base.replaceAll("/+$", "") : base;
        return trimmed + path + (pairs.isEmpty() ? "" : "?" + String.join("&", pairs));
    }
}
// @end
