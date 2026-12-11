// sdkloom Java kit: checked conversions from a JSON tree to typed values.
package dev.sdkloom.runtime;

import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.Base64;
import java.util.Arrays;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

// @block       json.decode
// @summary     Checked conversions used by generated models; a mismatch names the JSON path, the expected type and the value found. Unknown enum values are kept.
// @versions    >=8
// @source      [1] https://www.rfc-editor.org/rfc/rfc8259#section-2
// @quote       [1] "A JSON text is a sequence of tokens."
// @source      [2] https://docs.oracle.com/en/java/javase/11/docs/api/java.base/java/math/BigDecimal.html
// @quote       [2] "Immutable, arbitrary-precision signed decimal numbers."
// @source      [3] https://www.rfc-editor.org/rfc/rfc3339#section-5.6
// @quote       [3] "date-time       = full-date "T" full-time"
// @source      [4] https://www.rfc-editor.org/rfc/rfc4648#section-4
// @quote       [4] "The Base 64 encoding is designed to represent arbitrary sequences of octets in a form that allows the use of both upper- and lowercase letters but that need not be human readable."
// @retrieved   2026-12-11
// @tests       tests/dev/sdkloom/runtime/JsonTest.java
// @requirement SDKL-JSON-001
// @requirement SDKL-JSON-002
// @requirement SDKL-JSON-003
public final class Decode {
    private Decode() {
    }

    static String describe(Object value) {
        if (value == null) {
            return "null";
        }
        if (value instanceof Boolean) {
            return "boolean " + value;
        }
        if (value instanceof String) {
            return "string " + Json.write(value);
        }
        if (value instanceof BigDecimal) {
            return "number " + ((BigDecimal) value).toString();
        }
        if (value instanceof Number) {
            return "number " + value;
        }
        if (value instanceof List) {
            return "array";
        }
        return "object";
    }

    public static DecodeException mismatch(String path, String expected, Object value) {
        return new DecodeException(path, "expected " + expected + ", got " + describe(value));
    }

    /** What JSON calls a value of a parsed tree: a oneOf is read by it. */
    public static String kind(Object value) {
        if (value == null) {
            return "null";
        }
        if (value instanceof String) {
            return "string";
        }
        if (value instanceof Boolean) {
            return "boolean";
        }
        if (value instanceof Number) {
            return "number";
        }
        return value instanceof List ? "array" : value instanceof Map ? "object" : "other";
    }

    /** The error for a value whose JSON kind is none of a oneOf's variants. */
    public static DecodeException oneOfMismatch(String path, List<String> kinds, Object value) {
        return mismatch(path, "a value of one of these JSON kinds: " + String.join(", ", kinds), value);
    }

    @SuppressWarnings("unchecked")
    public static Map<String, Object> object(Object value, String path) {
        if (!(value instanceof Map)) {
            throw mismatch(path, "an object", value);
        }
        return (Map<String, Object>) value;
    }

    public static String string(Object value, String path) {
        if (!(value instanceof String)) {
            throw mismatch(path, "a string", value);
        }
        return (String) value;
    }

    private static BigDecimal numeric(Object value) {
        if (value instanceof BigDecimal) {
            return (BigDecimal) value;
        }
        if (value instanceof Double || value instanceof Float) {
            return BigDecimal.valueOf(((Number) value).doubleValue());
        }
        if (value instanceof Number) {
            return BigDecimal.valueOf(((Number) value).longValue());
        }
        return null;
    }

    public static Double number(Object value, String path) {
        BigDecimal number = numeric(value);
        if (number == null) {
            throw mismatch(path, "a number", value);
        }
        return number.doubleValue();
    }

    public static Long integer(Object value, String path) {
        BigDecimal number = numeric(value);
        if (number == null) {
            throw mismatch(path, "an integer", value);
        }
        try {
            return number.stripTrailingZeros().longValueExact();
        } catch (ArithmeticException error) {
            throw mismatch(path, "an integer", value);
        }
    }

    public static Boolean bool(Object value, String path) {
        if (!(value instanceof Boolean)) {
            throw mismatch(path, "a boolean", value);
        }
        return (Boolean) value;
    }

    /** Decimals travel as strings to keep every digit; plain JSON numbers are accepted too. */
    public static BigDecimal decimal(Object value, String path) {
        BigDecimal number = numeric(value);
        if (number != null) {
            return number;
        }
        if (value instanceof String && ((String) value).matches("-?\\d+(\\.\\d+)?")) {
            return new BigDecimal((String) value);
        }
        throw mismatch(path, "a decimal", value);
    }

    /** Any string is accepted so a value added by the server later does not break the SDK. */
    public static String enumValue(Object value, String path, List<String> known) {
        if (!(value instanceof String)) {
            throw mismatch(path, "one of " + String.join(", ", known), value);
        }
        return (String) value;
    }

    public static Decoder<String> enumOf(String... known) {
        List<String> values = Collections.unmodifiableList(Arrays.asList(known.clone()));
        return (value, path) -> enumValue(value, path, values);
    }

    public static <T> List<T> list(Object value, String path, Decoder<T> item) {
        if (!(value instanceof List)) {
            throw mismatch(path, "an array", value);
        }
        List<?> source = (List<?>) value;
        List<T> result = new ArrayList<>(source.size());
        for (int i = 0; i < source.size(); i++) {
            result.add(item.decode(source.get(i), path + "[" + i + "]"));
        }
        return Collections.unmodifiableList(result);
    }

    public static <T> Decoder<List<T>> listOf(Decoder<T> item) {
        return (value, path) -> list(value, path, item);
    }

    public static <T> Map<String, T> map(Object value, String path, Decoder<T> item) {
        Map<String, Object> source = object(value, path);
        Map<String, T> result = new LinkedHashMap<>();
        for (Map.Entry<String, Object> entry : source.entrySet()) {
            result.put(entry.getKey(), item.decode(entry.getValue(), path + "." + entry.getKey()));
        }
        return Collections.unmodifiableMap(result);
    }

    public static <T> Decoder<Map<String, T>> mapOf(Decoder<T> item) {
        return (value, path) -> map(value, path, item);
    }

    /** Reads a required field: absent is an error, null is allowed only when nullable. */
    public static <T> T required(Map<String, Object> obj, String name, String path, Decoder<T> decode, boolean nullable) {
        String fieldPath = path + "." + name;
        if (!obj.containsKey(name)) {
            throw new DecodeException(fieldPath, "is required");
        }
        Object value = obj.get(name);
        if (value == null && nullable) {
            return null;
        }
        return decode.decode(value, fieldPath);
    }

    /** Reads an optional field; call only when obj contains the name. */
    public static <T> T optional(Map<String, Object> obj, String name, String path, Decoder<T> decode, boolean nullable) {
        return required(obj, name, path, decode, nullable);
    }

    /** Fields of obj that are not in known: kept so that re-encoding loses nothing. */
    public static Map<String, Object> extra(Map<String, Object> obj, Set<String> known) {
        Map<String, Object> result = new LinkedHashMap<>();
        for (Map.Entry<String, Object> entry : obj.entrySet()) {
            if (!known.contains(entry.getKey())) {
                result.put(entry.getKey(), entry.getValue());
            }
        }
        return Collections.unmodifiableMap(result);
    }

    public static final Decoder<String> STRING = Decode::string;
    public static final Decoder<Long> INTEGER = Decode::integer;
    public static final Decoder<Double> NUMBER = Decode::number;
    public static final Decoder<Boolean> BOOLEAN = Decode::bool;
    public static final Decoder<BigDecimal> DECIMAL = Decode::decimal;
    public static final Decoder<Object> ANY = (value, path) -> value;
    public static final Decoder<Object> ANY_NON_NULL = (value, path) -> {
        if (value == null) {
            throw mismatch(path, "a JSON value other than null", value);
        }
        return value;
    };
    public static final Decoder<String> DATETIME = Decode::datetime;
    public static final Decoder<String> DATE = Decode::date;
    public static final Decoder<String> UUID = Decode::uuid;
    public static final Decoder<byte[]> BYTES = Decode::bytes;

    private static boolean digits(String text, int from, int to) {
        if (to > text.length()) {
            return false;
        }
        for (int i = from; i < to; i++) {
            char c = text.charAt(i);
            if (c < '0' || c > '9') {
                return false;
            }
        }
        return true;
    }

    private static int number(String text, int from, int to) {
        return Integer.parseInt(text.substring(from, to));
    }

    /** RFC 3339 full-date: YYYY-MM-DD with a real month and a day that month has. */
    private static boolean fullDate(String text, int from) {
        if (!digits(text, from, from + 4) || !digits(text, from + 5, from + 7) || !digits(text, from + 8, from + 10) || text.charAt(from + 4) != '-' || text.charAt(from + 7) != '-') {
            return false;
        }
        int year = number(text, from, from + 4);
        int month = number(text, from + 5, from + 7);
        int day = number(text, from + 8, from + 10);
        if (month < 1 || month > 12 || day < 1) {
            return false;
        }
        boolean leap = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
        int[] days = {31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31};
        return day <= days[month - 1];
    }

    /** RFC 3339 date-time: full-date, T or t, hh:mm:ss, optional fraction, then Z or a numeric offset. */
    private static boolean fullDateTime(String text) {
        if (text.length() < 20 || !fullDate(text, 0) || (text.charAt(10) != 'T' && text.charAt(10) != 't')) {
            return false;
        }
        if (!digits(text, 11, 13) || !digits(text, 14, 16) || !digits(text, 17, 19) || text.charAt(13) != ':' || text.charAt(16) != ':') {
            return false;
        }
        if (number(text, 11, 13) > 23 || number(text, 14, 16) > 59 || number(text, 17, 19) > 60) {
            return false;
        }
        int at = 19;
        if (text.charAt(at) == '.') {
            int end = at + 1;
            while (end < text.length() && text.charAt(end) >= '0' && text.charAt(end) <= '9') {
                end++;
            }
            if (end == at + 1) {
                return false;
            }
            at = end;
        }
        if (at >= text.length()) {
            return false;
        }
        char zone = text.charAt(at);
        if (zone == 'Z' || zone == 'z') {
            return at + 1 == text.length();
        }
        return (zone == '+' || zone == '-') && text.length() == at + 6 && digits(text, at + 1, at + 3) && text.charAt(at + 3) == ':' && digits(text, at + 4, at + 6)
            && number(text, at + 1, at + 3) <= 23 && number(text, at + 4, at + 6) <= 59;
    }

    /** A string that is an RFC 3339 date-time; kept as received. */
    public static String datetime(Object value, String path) {
        if (!(value instanceof String) || !fullDateTime((String) value)) {
            throw mismatch(path, "an RFC 3339 date-time", value);
        }
        return (String) value;
    }

    /** A string that is an RFC 3339 full-date (YYYY-MM-DD); kept as received. */
    public static String date(Object value, String path) {
        if (!(value instanceof String) || ((String) value).length() != 10 || !fullDate((String) value, 0)) {
            throw mismatch(path, "an RFC 3339 date", value);
        }
        return (String) value;
    }

    /** A string in the 8-4-4-4-12 hexadecimal form of RFC 9562, either case; kept as received. */
    public static String uuid(Object value, String path) {
        if (value instanceof String) {
            String text = (String) value;
            boolean ok = text.length() == 36;
            for (int i = 0; ok && i < 36; i++) {
                char c = text.charAt(i);
                ok = i == 8 || i == 13 || i == 18 || i == 23 ? c == '-' : Character.digit(c, 16) >= 0 && c < 128;
            }
            if (ok) {
                return text;
            }
        }
        throw mismatch(path, "a UUID", value);
    }

    /** Standard-alphabet base64 (RFC 4648 section 4); the padding may be left out, anything else is an error. */
    public static byte[] bytes(Object value, String path) {
        if (value instanceof String) {
            String text = (String) value;
            int end = text.length();
            while (end > 0 && text.charAt(end - 1) == '=' && text.length() - end < 2) {
                end--;
            }
            int padding = text.length() - end;
            boolean ok = end % 4 != 1 && (padding == 0 || text.length() % 4 == 0);
            for (int i = 0; ok && i < end; i++) {
                char c = text.charAt(i);
                ok = c >= 'A' && c <= 'Z' || c >= 'a' && c <= 'z' || c >= '0' && c <= '9' || c == '+' || c == '/';
            }
            if (ok) {
                return Base64.getDecoder().decode(text.substring(0, end));
            }
        }
        throw mismatch(path, "base64 bytes", value);
    }

    /** Equality for model fields: byte arrays compare by content, also inside lists and maps. */
    public static boolean same(Object a, Object b) {
        if (a instanceof byte[] && b instanceof byte[]) {
            return Arrays.equals((byte[]) a, (byte[]) b);
        }
        if (a instanceof List && b instanceof List) {
            List<?> left = (List<?>) a;
            List<?> right = (List<?>) b;
            if (left.size() != right.size()) {
                return false;
            }
            for (int i = 0; i < left.size(); i++) {
                if (!same(left.get(i), right.get(i))) {
                    return false;
                }
            }
            return true;
        }
        if (a instanceof Map && b instanceof Map) {
            Map<?, ?> left = (Map<?, ?>) a;
            Map<?, ?> right = (Map<?, ?>) b;
            if (left.size() != right.size()) {
                return false;
            }
            for (Map.Entry<?, ?> entry : left.entrySet()) {
                if (!right.containsKey(entry.getKey()) || !same(entry.getValue(), right.get(entry.getKey()))) {
                    return false;
                }
            }
            return true;
        }
        return a == null ? b == null : a.equals(b);
    }

    /** The hash that goes with same(). */
    public static int hash(Object value) {
        if (value instanceof byte[]) {
            return Arrays.hashCode((byte[]) value);
        }
        if (value instanceof List) {
            int result = 1;
            for (Object item : (List<?>) value) {
                result = 31 * result + hash(item);
            }
            return result;
        }
        if (value instanceof Map) {
            int result = 0;
            for (Map.Entry<?, ?> entry : ((Map<?, ?>) value).entrySet()) {
                result += (entry.getKey() == null ? 0 : entry.getKey().hashCode()) ^ hash(entry.getValue());
            }
            return result;
        }
        return value == null ? 0 : value.hashCode();
    }

    /** The JSON form of bytes: standard-alphabet base64 with padding. */
    public static String base64(byte[] value) {
        return Base64.getEncoder().encodeToString(value);
    }
}
// @end
