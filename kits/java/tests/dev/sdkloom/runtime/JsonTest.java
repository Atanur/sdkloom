// @requirement SDKL-JSON-001
// @requirement SDKL-JSON-002
// @requirement SDKL-JSON-003
// @requirement SDKL-JSON-004
package dev.sdkloom.runtime;

import static dev.sdkloom.runtime.TestData.setOf;
import static dev.sdkloom.runtime.TestData.mapOf;
import static dev.sdkloom.runtime.TestData.listOf;
import static dev.sdkloom.runtime.Assert.assertEquals;
import static dev.sdkloom.runtime.Assert.assertNull;
import static dev.sdkloom.runtime.Assert.assertThrows;

import java.math.BigDecimal;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

public class JsonTest {
    @Test
    public void parsesAndWritesKeepingKeyOrderAndDigits() {
        String text = "{\"z\":1,\"a\":[true,false,null],\"n\":0.10000000000000000001,\"s\":\"\\u00e7\\\"\\n\"}";

        Object value = Json.parse(text);

        assertEquals(text.replace("\\u00e7", "ç"), Json.write(value));
        assertEquals(new BigDecimal("0.10000000000000000001"), ((Map<?, ?>) value).get("n"));
    }

    @Test
    public void writesUtf8AndEscapesControlCharacters() {
        assertEquals("\"ş\\u0001\"", Json.write("ş\u0001"));
        assertEquals(new byte[] {'"', (byte) 0xC5, (byte) 0x9F, '"'}, Json.encode("ş"));
    }

    @Test
    public void rejectsMalformedJson() {
        for (String text : listOf("", "{", "[1,]", "{\"a\" 1}", "01", "tru", "\"x", "1 2")) {
            assertThrows(DecodeException.class, () -> Json.parse(text));
        }
    }

    @Test
    public void mismatchesNameThePathTheExpectedTypeAndTheValue() {
        DecodeException error = assertThrows(DecodeException.class, () -> Decode.list(Json.parse("[\"a\",2]"), "$.tags", Decode.STRING));

        assertEquals("$.tags[1]: expected a string, got number 2", error.getMessage());
        assertEquals("$.tags[1]", error.path());
    }

    @Test
    public void kindNamesWhatJsonCallsAValueAndOneOfMismatchListsTheAcceptedKinds() {
        assertEquals(
            listOf("null", "string", "boolean", "number", "number", "array", "object"),
            listOf(Decode.kind(null), Decode.kind("a"), Decode.kind(true), Decode.kind(1L), Decode.kind(new BigDecimal("1.5")), Decode.kind(listOf(1)), Decode.kind(mapOf("a", 1))));
        DecodeException error = assertThrows(DecodeException.class, () -> {
            throw Decode.oneOfMismatch("$.to", listOf("string", "array"), 5L);
        });

        assertEquals("$.to: expected a value of one of these JSON kinds: string, array, got number 5", error.getMessage());
    }

    @Test
    public void optionalAndNullableAreIndependent() {
        Map<String, Object> obj = Decode.object(Json.parse("{\"a\":null}"), "$");

        assertNull(Decode.required(obj, "a", "$", Decode.STRING, true));
        assertEquals("$.a: expected a string, got null", assertThrows(DecodeException.class, () -> Decode.required(obj, "a", "$", Decode.STRING, false)).getMessage());
        assertEquals("$.b: is required", assertThrows(DecodeException.class, () -> Decode.required(obj, "b", "$", Decode.STRING, true)).getMessage());
    }

    @Test
    public void unknownEnumValuesAndFieldsAreKept() {
        Map<String, Object> obj = Decode.object(Json.parse("{\"status\":\"disputed\",\"brandNew\":1}"), "$");

        assertEquals("disputed", Decode.enumOf("pending", "paid").decode(obj.get("status"), "$.status"));
        assertEquals(mapOf("brandNew", new BigDecimal("1")), Decode.extra(obj, setOf("status")));
    }

    @Test
    public void numbersIntegersAndDecimals() {
        assertEquals(3L, Decode.integer(new BigDecimal("3.0"), "$"));
        assertThrows(DecodeException.class, () -> Decode.integer(new BigDecimal("3.5"), "$"));
        assertEquals(Long.MAX_VALUE, Decode.integer(new BigDecimal("9223372036854775807"), "$"));
        assertEquals(Long.MIN_VALUE, Decode.integer(new BigDecimal("-9223372036854775808"), "$"));
        assertThrows(DecodeException.class, () -> Decode.integer(new BigDecimal("9223372036854775808"), "$"));
        assertEquals(1.5, Decode.number(new BigDecimal("1.5"), "$"));
        assertEquals(new BigDecimal("10.50"), Decode.decimal("10.50", "$"));
        assertThrows(DecodeException.class, () -> Decode.decimal("ten", "$"));
        assertEquals(Boolean.TRUE, Decode.bool(true, "$"));
    }

    @Test
    public void mapsDecodeEveryValue() {
        Map<String, Object> source = new LinkedHashMap<>();
        source.put("a", "x");

        assertEquals(mapOf("a", "x"), Decode.mapOf(Decode.STRING).decode(source, "$"));
        assertEquals(listOf(listOf("x")), Decode.listOf(Decode.listOf(Decode.STRING)).decode(listOf(listOf("x")), "$"));
    }
}
