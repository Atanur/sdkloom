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
import static dev.sdkloom.runtime.Assert.assertTrue;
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

    @Test
    public void acceptsRfc3339DatesAndDateTimesAndKeepsThemAsReceived() {
        for (String text : listOf("2026-01-01T00:00:00Z", "2024-02-29t23:59:60.123+23:59", "1999-12-31T12:00:00-00:00")) {
            assertEquals(text, Decode.DATETIME.decode(text, "$"));
        }
        assertEquals("2000-02-29", Decode.DATE.decode("2000-02-29", "$"));
    }

    @Test
    public void rejectsBadDatesAndDateTimes() {
        for (String text : listOf("2026-13-01T00:00:00Z", "2026-02-29T00:00:00Z", "1900-02-29T00:00:00Z", "2026-01-01 00:00:00Z", "2026-01-01T24:00:00Z", "2026-01-01T00:60:00Z",
            "2026-01-01T00:00:61Z", "2026-01-01T00:00:00", "2026-01-01T00:00:00.Z", "2026-01-01T00:00:00+24:00", "2026-01-01T00:00:00+01:60", "2026-01-01T00:00:00+0100", "2026-01-01")) {
            assertThrows(DecodeException.class, () -> Decode.DATETIME.decode(text, "$"));
        }
        for (String text : listOf("2026-04-31", "2026-00-10", "2026-1-10", "2026-01-01T00:00:00Z", "")) {
            assertThrows(DecodeException.class, () -> Decode.DATE.decode(text, "$"));
        }
        assertEquals("$.at: expected an RFC 3339 date-time, got string \"x\"", assertThrows(DecodeException.class, () -> Decode.DATETIME.decode("x", "$.at")).getMessage());
        assertThrows(DecodeException.class, () -> Decode.DATE.decode(5, "$"));
    }

    @Test
    public void readsUuidsOfEitherCase() {
        assertEquals("00000000-0000-4000-8000-000000000000", Decode.UUID.decode("00000000-0000-4000-8000-000000000000", "$"));
        assertEquals("ABCDEF01-2345-6789-abcd-ef0123456789", Decode.UUID.decode("ABCDEF01-2345-6789-abcd-ef0123456789", "$"));
        for (String text : listOf("00000000000040008000000000000000", "0000000g-0000-4000-8000-000000000000", "00000000-0000-4000-8000-00000000000", "{00000000-0000-4000-8000-000000000000}")) {
            assertThrows(DecodeException.class, () -> Decode.UUID.decode(text, "$"));
        }
    }

    @Test
    public void base64BytesUseThePaddedStandardAlphabetAndAcceptMissingPadding() {
        assertEquals("aGk=", Decode.base64(new byte[] {'h', 'i'}));
        assertEquals(new byte[] {'h', 'i'}, Decode.BYTES.decode("aGk=", "$"));
        assertEquals(new byte[] {'h', 'i'}, Decode.BYTES.decode("aGk", "$"));
        assertEquals(new byte[0], Decode.BYTES.decode("", "$"));
        assertEquals(new byte[] {(byte) 0xfb, (byte) 0xff}, Decode.BYTES.decode("+/8=", "$"));
        for (String text : listOf("-_8=", "aG k=", "aGk=\n", "a", "aGkxa", "aGk==", "aG=k", "a===", "=", "aGk=aGk=")) {
            assertEquals("$: expected base64 bytes, got string " + Json.write(text), assertThrows(DecodeException.class, () -> Decode.BYTES.decode(text, "$")).getMessage());
        }
        assertThrows(DecodeException.class, () -> Decode.BYTES.decode(5, "$"));
    }

    @Test
    public void anyKeepsEveryValueAndTheNonNullFormRejectsNull() {
        assertNull(Decode.ANY.decode(null, "$"));
        assertEquals(listOf(), Decode.ANY.decode(listOf(), "$"));
        assertThrows(DecodeException.class, () -> Decode.ANY_NON_NULL.decode(null, "$.data"));
    }

    @Test
    public void sameAndHashCompareBytesByContentInsideListsAndMaps() {
        List<Object> a = listOf(new byte[] {1, 2}, mapOf("k", new byte[] {3}));
        List<Object> b = listOf(new byte[] {1, 2}, mapOf("k", new byte[] {3}));
        List<Object> c = listOf(new byte[] {1, 2}, mapOf("k", new byte[] {4}));
        assertTrue(Decode.same(a, b));
        assertTrue(!Decode.same(a, c));
        assertEquals(Decode.hash(a), Decode.hash(b));
        assertTrue(Decode.same(null, null) && !Decode.same(null, "x"));
    }
}
