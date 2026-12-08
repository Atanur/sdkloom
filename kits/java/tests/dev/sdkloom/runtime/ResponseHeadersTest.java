// @requirement SDKL-HTTP-012
package dev.sdkloom.runtime;

import static dev.sdkloom.runtime.Assert.assertEquals;
import static dev.sdkloom.runtime.Assert.assertThrows;
import static dev.sdkloom.runtime.TestData.entry;
import static dev.sdkloom.runtime.TestData.listOf;

import java.math.BigDecimal;
import java.util.Map;
import java.util.Optional;

public final class ResponseHeadersTest {
    private static HttpResponse response(Map.Entry<String, String>... headers) {
        return new HttpResponse(200, listOf(headers), new byte[0]);
    }

    @SuppressWarnings("unchecked")
    @Test
    public void convertsHeadersCaseInsensitively() {
        HttpResponse response = response(entry("ETag", "\"v1\""), entry("X-RateLimit-Remaining", "41"), entry("x-ratio", "0.5"), entry("x-cached", "true"), entry("x-price", "10.50"));

        assertEquals("\"v1\"", ResponseHeaders.text(response, "etag"));
        assertEquals(Optional.of(41L), ResponseHeaders.optionalInteger(response, "X-RATELIMIT-REMAINING"));
        assertEquals(Optional.of(0.5), ResponseHeaders.optionalNumber(response, "x-ratio"));
        assertEquals(Optional.of(true), ResponseHeaders.optionalBool(response, "x-cached"));
        assertEquals(Optional.of(new BigDecimal("10.50")), ResponseHeaders.optionalDecimal(response, "x-price"));
        assertEquals(Optional.of("\"v1\""), ResponseHeaders.optionalText(response, "etag"));
        assertEquals(41L, ResponseHeaders.integer(response, "x-ratelimit-remaining"));
        assertEquals(0.5, ResponseHeaders.number(response, "x-ratio"));
        assertEquals(true, ResponseHeaders.bool(response, "x-cached"));
        assertEquals(new BigDecimal("10.50"), ResponseHeaders.decimal(response, "x-price"));
    }

    @SuppressWarnings("unchecked")
    @Test
    public void anAbsentOptionalHeaderIsEmptyAndARequiredOneIsADecodeException() {
        HttpResponse response = response();

        assertEquals(Optional.<Long>empty(), ResponseHeaders.optionalInteger(response, "x-left"));
        assertEquals(Optional.<String>empty(), ResponseHeaders.optionalText(response, "x-left"));
        assertEquals(Optional.<Double>empty(), ResponseHeaders.optionalNumber(response, "x-left"));
        assertEquals(Optional.<Boolean>empty(), ResponseHeaders.optionalBool(response, "x-left"));
        assertEquals(Optional.<BigDecimal>empty(), ResponseHeaders.optionalDecimal(response, "x-left"));
        DecodeException error = assertThrows(DecodeException.class, () -> ResponseHeaders.integer(response, "x-left"));
        assertEquals("header x-left: the response has no such header", error.getMessage());
    }

    @SuppressWarnings("unchecked")
    @Test
    public void textThatDoesNotConvertIsADecodeException() {
        assertThrows(DecodeException.class, () -> ResponseHeaders.integer(response(entry("h", "many")), "h"));
        assertThrows(DecodeException.class, () -> ResponseHeaders.number(response(entry("h", "fast")), "h"));
        assertThrows(DecodeException.class, () -> ResponseHeaders.bool(response(entry("h", "yes")), "h"));
        assertThrows(DecodeException.class, () -> ResponseHeaders.decimal(response(entry("h", "ten")), "h"));
    }
}
