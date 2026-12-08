// sdkloom Java kit: typed response headers.
package dev.sdkloom.runtime;

import java.math.BigDecimal;
import java.util.Optional;

// @block       http.response-headers
// @summary     Reads a response header an operation declares: matched case-insensitively, converted to the declared type (text, integer, number, bool or decimal), absent when an optional one is not sent; a required header that is missing or does not convert is a DecodeException.
// @versions    >=8
// @source      [1] https://www.rfc-editor.org/rfc/rfc9110#section-5.1
// @quote       [1] "Field names are case-insensitive"
// @retrieved   2026-12-08
// @tests       tests/dev/sdkloom/runtime/ResponseHeadersTest.java
// @requirement SDKL-HTTP-012
public final class ResponseHeaders {
    private ResponseHeaders() {
    }

    private static String text(HttpResponse response, String wire, boolean optional) {
        String text = response.header(wire);
        if (text == null && !optional) {
            throw new DecodeException("header " + wire, "the response has no such header");
        }
        return text;
    }

    private static DecodeException mismatch(String wire, String expected, String text) {
        return new DecodeException("header " + wire, "expected " + expected + ", got \"" + text + "\"");
    }

    /** A required text header. */
    public static String text(HttpResponse response, String wire) {
        return text(response, wire, false);
    }

    /** An optional text header. */
    public static Optional<String> optionalText(HttpResponse response, String wire) {
        return Optional.ofNullable(text(response, wire, true));
    }

    /** A required header holding a whole number that fits 64 bits. */
    public static long integer(HttpResponse response, String wire) {
        String text = text(response, wire, false);
        try {
            return Long.parseLong(text);
        } catch (NumberFormatException error) {
            throw mismatch(wire, "an integer", text);
        }
    }

    public static Optional<Long> optionalInteger(HttpResponse response, String wire) {
        return response.header(wire) == null ? Optional.<Long>empty() : Optional.of(integer(response, wire));
    }

    /** A required header holding a number. */
    public static double number(HttpResponse response, String wire) {
        String text = text(response, wire, false);
        try {
            return Double.parseDouble(text.trim());
        } catch (NumberFormatException error) {
            throw mismatch(wire, "a number", text);
        }
    }

    public static Optional<Double> optionalNumber(HttpResponse response, String wire) {
        return response.header(wire) == null ? Optional.<Double>empty() : Optional.of(number(response, wire));
    }

    /** A required header that is true or false. */
    public static boolean bool(HttpResponse response, String wire) {
        String text = text(response, wire, false);
        if ("true".equals(text) || "false".equals(text)) {
            return "true".equals(text);
        }
        throw mismatch(wire, "true or false", text);
    }

    public static Optional<Boolean> optionalBool(HttpResponse response, String wire) {
        return response.header(wire) == null ? Optional.<Boolean>empty() : Optional.of(bool(response, wire));
    }

    /** A required header holding a decimal such as 10.50. */
    public static BigDecimal decimal(HttpResponse response, String wire) {
        String text = text(response, wire, false);
        if (!text.matches("-?\\d+(\\.\\d+)?")) {
            throw mismatch(wire, "a decimal", text);
        }
        return new BigDecimal(text);
    }

    public static Optional<BigDecimal> optionalDecimal(HttpResponse response, String wire) {
        return response.header(wire) == null ? Optional.<BigDecimal>empty() : Optional.of(decimal(response, wire));
    }
}
// @end
