// sdkloom Java kit: a small, strict JSON reader and writer.
package dev.sdkloom.runtime;

import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

// @block       json.codec
// @summary     Parses JSON into maps (keeping key order), lists, strings, BigDecimal numbers, booleans and null, and writes such trees back as compact UTF-8 JSON.
// @versions    >=8
// @source      [1] https://www.rfc-editor.org/rfc/rfc8259#section-7
// @quote       [1] "All Unicode characters may be placed within the quotation marks, except for the characters that MUST be escaped: quotation mark, reverse solidus, and the control characters (U+0000 through U+001F)."
// @source      [2] https://docs.oracle.com/en/java/javase/11/docs/api/java.base/java/math/BigDecimal.html
// @quote       [2] "Immutable, arbitrary-precision signed decimal numbers."
// @retrieved   2026-12-05
// @tests       tests/dev/sdkloom/runtime/JsonTest.java
// @requirement SDKL-JSON-004
public final class Json {
    private final String text;
    private int index;

    private Json(String text) {
        this.text = text;
    }

    /** Parses one JSON text. Numbers become BigDecimal so no digit is lost. */
    public static Object parse(String text) {
        Json reader = new Json(text);
        reader.skipSpace();
        Object value = reader.value();
        reader.skipSpace();
        if (reader.index != text.length()) {
            throw reader.fail("unexpected text after the JSON value");
        }
        return value;
    }

    /** Writes compact JSON. Accepts maps, lists, strings, numbers, booleans, null and JsonValue. */
    public static String write(Object value) {
        StringBuilder out = new StringBuilder();
        writeTo(out, value);
        return out.toString();
    }

    public static byte[] encode(Object value) {
        return write(value).getBytes(StandardCharsets.UTF_8);
    }

    private DecodeException fail(String message) {
        return new DecodeException("$", "invalid JSON at offset " + index + ": " + message);
    }

    private void skipSpace() {
        while (index < text.length() && " \t\n\r".indexOf(text.charAt(index)) >= 0) {
            index++;
        }
    }

    private boolean consume(String word) {
        if (text.startsWith(word, index)) {
            index += word.length();
            return true;
        }
        return false;
    }

    private Object value() {
        if (index >= text.length()) {
            throw fail("unexpected end");
        }
        char next = text.charAt(index);
        if (next == '{') {
            return object();
        }
        if (next == '[') {
            return array();
        }
        if (next == '"') {
            return string();
        }
        if (consume("true")) {
            return Boolean.TRUE;
        }
        if (consume("false")) {
            return Boolean.FALSE;
        }
        if (consume("null")) {
            return null;
        }
        return number();
    }

    private Map<String, Object> object() {
        Map<String, Object> result = new LinkedHashMap<>();
        index++;
        skipSpace();
        if (consume("}")) {
            return result;
        }
        while (true) {
            skipSpace();
            if (index >= text.length() || text.charAt(index) != '"') {
                throw fail("expected a string key");
            }
            String key = string();
            skipSpace();
            if (!consume(":")) {
                throw fail("expected ':'");
            }
            skipSpace();
            result.put(key, value());
            skipSpace();
            if (consume("}")) {
                return result;
            }
            if (!consume(",")) {
                throw fail("expected ',' or '}'");
            }
        }
    }

    private List<Object> array() {
        List<Object> result = new ArrayList<>();
        index++;
        skipSpace();
        if (consume("]")) {
            return result;
        }
        while (true) {
            skipSpace();
            result.add(value());
            skipSpace();
            if (consume("]")) {
                return result;
            }
            if (!consume(",")) {
                throw fail("expected ',' or ']'");
            }
        }
    }

    private String string() {
        StringBuilder out = new StringBuilder();
        index++;
        while (index < text.length()) {
            char c = text.charAt(index++);
            if (c == '"') {
                return out.toString();
            }
            if (c < 0x20) {
                throw fail("control character in string");
            }
            if (c != '\\') {
                out.append(c);
                continue;
            }
            if (index >= text.length()) {
                break;
            }
            char escape = text.charAt(index++);
            switch (escape) {
                case '"': out.append('"'); break;
                case '\\': out.append('\\'); break;
                case '/': out.append('/'); break;
                case 'b': out.append('\b'); break;
                case 'f': out.append('\f'); break;
                case 'n': out.append('\n'); break;
                case 'r': out.append('\r'); break;
                case 't': out.append('\t'); break;
                case 'u':
                    if (index + 4 > text.length()) {
                        throw fail("short unicode escape");
                    }
                    try {
                        out.append((char) Integer.parseInt(text.substring(index, index + 4), 16));
                    } catch (NumberFormatException error) {
                        throw fail("invalid unicode escape");
                    }
                    index += 4;
                    break;
                default:
                    throw fail("invalid escape \\" + escape);
            }
        }
        throw fail("unterminated string");
    }

    private BigDecimal number() {
        int start = index;
        while (index < text.length() && "+-0123456789.eE".indexOf(text.charAt(index)) >= 0) {
            index++;
        }
        String token = text.substring(start, index);
        if (!token.matches("-?(0|[1-9][0-9]*)(\\.[0-9]+)?([eE][+-]?[0-9]+)?")) {
            index = start;
            throw fail("unexpected character '" + (start < text.length() ? text.charAt(start) : ' ') + "'");
        }
        return new BigDecimal(token);
    }

    private static void writeTo(StringBuilder out, Object value) {
        if (value == null) {
            out.append("null");
        } else if (value instanceof JsonValue) {
            writeTo(out, ((JsonValue) value).toJson());
        } else if (value instanceof String) {
            writeString(out, (String) value);
        } else if (value instanceof Boolean) {
            out.append(value.toString());
        } else if (value instanceof BigDecimal) {
            out.append(((BigDecimal) value).toString());
        } else if (value instanceof Double || value instanceof Float) {
            double number = ((Number) value).doubleValue();
            if (Double.isNaN(number) || Double.isInfinite(number)) {
                throw new IllegalArgumentException("JSON has no representation for " + number);
            }
            out.append(Urls.scalar(value));
        } else if (value instanceof Number) {
            out.append(value.toString());
        } else if (value instanceof Map) {
            out.append('{');
            boolean first = true;
            for (Map.Entry<?, ?> entry : ((Map<?, ?>) value).entrySet()) {
                if (!first) {
                    out.append(',');
                }
                first = false;
                writeString(out, String.valueOf(entry.getKey()));
                out.append(':');
                writeTo(out, entry.getValue());
            }
            out.append('}');
        } else if (value instanceof List) {
            out.append('[');
            boolean first = true;
            for (Object item : (List<?>) value) {
                if (!first) {
                    out.append(',');
                }
                first = false;
                writeTo(out, item);
            }
            out.append(']');
        } else {
            throw new IllegalArgumentException("cannot write " + value.getClass().getName() + " as JSON");
        }
    }

    private static void writeString(StringBuilder out, String value) {
        out.append('"');
        for (int i = 0; i < value.length(); i++) {
            char c = value.charAt(i);
            if (c == '"') {
                out.append("\\\"");
            } else if (c == '\\') {
                out.append("\\\\");
            } else if (c == '\n') {
                out.append("\\n");
            } else if (c == '\r') {
                out.append("\\r");
            } else if (c == '\t') {
                out.append("\\t");
            } else if (c < 0x20) {
                out.append(String.format("\\u%04x", (int) c));
            } else {
                out.append(c);
            }
        }
        out.append('"');
    }

    /**
     * A copy of a JSON object with the values of the named keys replaced by [REDACTED], for the toString of a model
     * with secrets. Keys the object does not have, and null values, stay as they are.
     */
    @SuppressWarnings("unchecked")
    public static Object redacted(Object json, String... keys) {
        if (!(json instanceof Map)) {
            return json;
        }
        Map<String, Object> copy = new LinkedHashMap<>((Map<String, Object>) json);
        for (String key : keys) {
            if (copy.get(key) != null) {
                copy.put(key, Headers.REDACTED);
            }
        }
        return copy;
    }

    /** An unmodifiable copy of a JSON object, keeping key order. */
    public static Map<String, Object> copy(Map<String, Object> value) {
        return Collections.unmodifiableMap(new LinkedHashMap<>(value));
    }
}
// @end
