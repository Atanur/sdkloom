// sdkloom Java kit: checked conversions from a JSON tree to typed values.
package dev.sdkloom.runtime;

import java.math.BigDecimal;
import java.util.ArrayList;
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
// @retrieved   2026-12-05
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
}
// @end
