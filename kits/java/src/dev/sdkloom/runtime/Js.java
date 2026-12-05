// sdkloom Java kit: JavaScript semantics that transpiled middleware relies on.
package dev.sdkloom.runtime;

import java.math.BigDecimal;
import java.math.MathContext;
import java.math.RoundingMode;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.regex.Pattern;

// @block       lang.js
// @summary     String(value), Number(text), btoa(text), encodeURIComponent(text), randomUUID(), hmacSha256Hex and hmacSha256Base64 (UTF-8 key and text), strict equality, JSON field reads and literal maps and arrays with JavaScript's results, so transpiled middleware behaves like its TypeScript source.
// @versions    >=8
// @source      [1] https://tc39.es/ecma262/multipage/abstract-operations.html#sec-tostring
// @quote       [1] "The abstract operation ToString takes argument arg (an ECMAScript language value) and returns either a normal completion containing a String or a throw completion."
// @source      [2] https://tc39.es/ecma262/multipage/ecmascript-data-types-and-values.html#sec-numeric-types-number-tostring
// @quote       [2] "The abstract operation Number::toString takes arguments x (a Number) and radix (an integer in the inclusive interval from 2 to 36) and returns a String."
// @source      [3] https://tc39.es/ecma262/multipage/abstract-operations.html#sec-stringtonumber
// @quote       [3] "The abstract operation StringToNumber specifies how to convert a String value to a Number value, using the following grammar."
// @source      [4] https://developer.mozilla.org/en-US/docs/Web/API/Window/btoa
// @quote       [4] "The string contained a character that did not fit in a single byte."
// @source      [5] https://docs.oracle.com/en/java/javase/11/docs/api/java.base/java/util/Base64.html
// @quote       [5] "This class consists exclusively of static methods for obtaining encoders and decoders for the Base64 encoding scheme."
// @source      [6] https://docs.oracle.com/javase/8/docs/api/java/util/UUID.html#randomUUID--
// @quote       [6] "The UUID is generated using a cryptographically strong pseudo random number generator."
// @retrieved   2026-12-05
// @tests       tests/dev/sdkloom/runtime/JsTest.java
// @requirement SDKL-XPILE-001
public final class Js {
    private static final double MAX_PLAIN = 1e21;
    private static final double MIN_PLAIN = 1e-6;
    private static final Pattern DECIMAL = Pattern.compile("[+-]?(\\d+\\.?\\d*|\\.\\d+)([eE][+-]?\\d+)?");
    /** 17 significant digits always identify a double. */
    private static final int MAX_DIGITS = 17;
    private static final Pattern HEX = Pattern.compile("0[xX][0-9a-fA-F]+");
    /** What String.prototype.trim removes: white space and line terminators, including no-break and BOM. */
    private static final Pattern EDGE_SPACE = Pattern.compile("^[\\s\\u00A0\\uFEFF\\p{Zs}\\u2028\\u2029]+|[\\s\\u00A0\\uFEFF\\p{Zs}\\u2028\\u2029]+$");

    private Js() {
    }

    /**
     * The shortest decimal that reads back as the same double, as JavaScript and Python print numbers. Double.toString
     * gives the same only from JDK 19 on (1e23 is 9.999999999999999E22 on JDK 8 and 11).
     */
    static BigDecimal shortest(double value) {
        BigDecimal exact = new BigDecimal(value);
        for (int precision = 1; precision < MAX_DIGITS; precision++) {
            // The nearest decimal of this length may miss while its neighbour still reads back (2^-44 needs ...802, not ...801).
            BigDecimal best = null;
            for (RoundingMode mode : new RoundingMode[] {RoundingMode.HALF_EVEN, RoundingMode.FLOOR, RoundingMode.CEILING}) {
                BigDecimal candidate = exact.round(new MathContext(precision, mode));
                boolean closer = best == null || candidate.subtract(exact).abs().compareTo(best.subtract(exact).abs()) < 0;
                if (Double.parseDouble(candidate.toString()) == value && closer) {
                    best = candidate;
                }
            }
            if (best != null) {
                return best.stripTrailingZeros();
            }
        }
        return exact.round(new MathContext(MAX_DIGITS, RoundingMode.HALF_EVEN)).stripTrailingZeros();
    }

    static String number(double value) {
        if (Double.isNaN(value)) {
            return "NaN";
        }
        if (Double.isInfinite(value)) {
            return value > 0 ? "Infinity" : "-Infinity";
        }
        if (value == 0) {
            return "0";
        }
        // Integers above 2^53 too: JavaScript prints the shortest digits and pads with zeros (87003261217788850).
        BigDecimal digits = shortest(value);
        if (Math.abs(value) >= MAX_PLAIN || Math.abs(value) < MIN_PLAIN) {
            String unscaled = digits.unscaledValue().abs().toString();
            int exponent = unscaled.length() - 1 - digits.scale();
            String mantissa = unscaled.length() == 1 ? unscaled : unscaled.charAt(0) + "." + unscaled.substring(1);
            return (value < 0 ? "-" : "") + mantissa + "e" + (exponent < 0 ? "-" : "+") + Math.abs(exponent);
        }
        return digits.toPlainString();
    }

    /** String(value) as JavaScript writes it. Absent values (null) become "null". */
    public static String str(Object value) {
        if (value == null) {
            return "null";
        }
        if (value instanceof String) {
            return (String) value;
        }
        if (value instanceof Double || value instanceof Float || value instanceof BigDecimal) {
            return number(((Number) value).doubleValue());
        }
        if (value instanceof Number || value instanceof Boolean) {
            return value.toString();
        }
        if (value instanceof List) {
            List<String> parts = new ArrayList<>();
            for (Object item : (List<?>) value) {
                parts.add(item == null ? "" : str(item));
            }
            return String.join(",", parts);
        }
        return "[object Object]";
    }

    /** Number(text) as JavaScript parses it: trimmed, "" is 0, hex is allowed, anything else is NaN. */
    public static double number(Object text) {
        String trimmed = EDGE_SPACE.matcher(str(text)).replaceAll("");
        if (trimmed.isEmpty()) {
            return 0;
        }
        if (HEX.matcher(trimmed).matches()) {
            return Long.parseLong(trimmed.substring(2), 16);
        }
        if (trimmed.equals("Infinity") || trimmed.equals("+Infinity")) {
            return Double.POSITIVE_INFINITY;
        }
        if (trimmed.equals("-Infinity")) {
            return Double.NEGATIVE_INFINITY;
        }
        return DECIMAL.matcher(trimmed).matches() ? Double.parseDouble(trimmed) : Double.NaN;
    }

    /** btoa(text): Base64 of a string whose characters each fit in one byte, like JavaScript. */
    public static String btoa(String text) {
        for (int i = 0; i < text.length(); i++) {
            if (text.charAt(i) > 0xFF) {
                throw new IllegalStateException("InvalidCharacterError: the string contains a character that does not fit in a single byte");
            }
        }
        return Base64.getEncoder().encodeToString(text.getBytes(StandardCharsets.ISO_8859_1));
    }

    /** encodeURIComponent(text): letters, digits and - _ . ! ~ * ' ( ) stay; everything else is UTF-8 percent-encoded. */
    public static String encodeURIComponent(String text) {
        return Urls.pathSegment(text);
    }

    /** Text as UTF-8 bytes, e.g. for a request body. */
    public static byte[] utf8(String text) {
        return text.getBytes(StandardCharsets.UTF_8);
    }

    /** a === b in the subset: numbers compare by value, null equals null, nothing is coerced. */
    public static boolean same(Object left, Object right) {
        if (left instanceof Number && right instanceof Number) {
            return ((Number) left).doubleValue() == ((Number) right).doubleValue();
        }
        return Objects.equals(left, right);
    }

    /** value.name for a JSON value: a missing field is null; reading from null fails like JavaScript. */
    public static Object get(Object value, String name) {
        if (value == null) {
            throw new IllegalStateException("Cannot read properties of null (reading '" + name + "')");
        }
        return value instanceof Map ? ((Map<?, ?>) value).get(name) : null;
    }

    /** An object literal: keys and values in pairs, order kept, null values allowed. */
    public static Map<String, Object> map(Object... pairs) {
        Map<String, Object> result = new LinkedHashMap<>();
        for (int i = 0; i < pairs.length; i += 2) {
            result.put((String) pairs[i], pairs[i + 1]);
        }
        return result;
    }

    /** An array literal; null items allowed. */
    public static List<Object> list(Object... items) {
        return new ArrayList<>(Arrays.asList(items));
    }

    /** The items of a JSON array for `for … of`. */
    public static List<?> iterate(Object value) {
        if (!(value instanceof List)) {
            throw new IllegalStateException(str(value) + " is not iterable");
        }
        return (List<?>) value;
    }

    /** randomUUID(): a random version 4 UUID in lower case. */
    public static String randomUUID() {
        return java.util.UUID.randomUUID().toString();
    }

    private static byte[] hmacSha256(String key, String text) {
        try {
            javax.crypto.Mac mac = javax.crypto.Mac.getInstance("HmacSHA256");
            mac.init(new javax.crypto.spec.SecretKeySpec(key.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
            return mac.doFinal(text.getBytes(StandardCharsets.UTF_8));
        } catch (java.security.GeneralSecurityException impossible) {
            throw new IllegalStateException("HmacSHA256 is not available", impossible);
        }
    }

    /** hmacSha256Hex(key, text): HMAC-SHA256 of UTF-8 text with a UTF-8 key, in lower-case hex. */
    public static String hmacSha256Hex(String key, String text) {
        StringBuilder out = new StringBuilder();
        for (byte value : hmacSha256(key, text)) {
            out.append(Character.forDigit((value >> 4) & 0xf, 16)).append(Character.forDigit(value & 0xf, 16));
        }
        return out.toString();
    }

    /** hmacSha256Base64(key, text): HMAC-SHA256 of UTF-8 text with a UTF-8 key, in Base64. */
    public static String hmacSha256Base64(String key, String text) {
        return Base64.getEncoder().encodeToString(hmacSha256(key, text));
    }

    /** A JSON object used as event fields. */
    @SuppressWarnings("unchecked")
    public static Map<String, Object> asMap(Object value) {
        if (!(value instanceof Map)) {
            throw new IllegalStateException(str(value) + " is not an object");
        }
        return (Map<String, Object>) value;
    }
}
// @end
