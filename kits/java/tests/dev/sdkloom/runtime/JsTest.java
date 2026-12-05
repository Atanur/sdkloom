// @requirement SDKL-XPILE-001
package dev.sdkloom.runtime;

import static dev.sdkloom.runtime.TestData.mapOf;
import static dev.sdkloom.runtime.TestData.listOf;
import static dev.sdkloom.runtime.Assert.assertEquals;
import static dev.sdkloom.runtime.Assert.assertNull;
import static dev.sdkloom.runtime.Assert.assertThrows;
import static dev.sdkloom.runtime.Assert.assertTrue;

import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Map;

public class JsTest {
    @Test
    public void convertsValuesLikeJavaScriptString() {
        Object[][] cases = {
            {null, "null"}, {true, "true"}, {2L, "2"}, {2.0, "2"}, {-0.0, "0"}, {0.5, "0.5"}, {1e21, "1e+21"}, {1e-7, "1e-7"}, {1e-5, "0.00001"},
            // Double.toString differs before JDK 19 for these; JavaScript prints the shortest digits.
            {1e23, "1e+23"}, {8.41e21, "8.41e+21"}, {Math.pow(2, -44), "5.684341886080802e-14"}, {0.1 + 0.2, "0.30000000000000004"}, {8.700326121778885e16, "87003261217788850"},
            {-2.5e-6, "-0.0000025"}, {123456789012.5, "123456789012.5"}, {0.1 + 0.2, "0.30000000000000004"}, {8.700326121778885e16, "87003261217788850"}, {Double.NaN, "NaN"},
            {Double.POSITIVE_INFINITY, "Infinity"}, {Double.NEGATIVE_INFINITY, "-Infinity"}, {"ş", "ş"}, {new BigDecimal("12.50"), "12.5"},
            {Arrays.asList(1L, "a", null), "1,a,"}, {mapOf("a", 1), "[object Object]"},
        };
        for (Object[] item : cases) {
            assertEquals(item[1], Js.str(item[0]));
        }
    }

    @Test
    public void parsesTextLikeJavaScriptNumber() {
        assertEquals(12.0, Js.number(" 12 "));
        assertEquals(0.0, Js.number(""));
        assertEquals(1000.0, Js.number("1e3"));
        assertEquals(16.0, Js.number("0x10"));
        assertEquals(-1.5, Js.number("-1.5"));
        assertEquals(Double.POSITIVE_INFINITY, Js.number("Infinity"));
        assertTrue(Double.isNaN(Js.number("12px")), "12px");
        assertTrue(Double.isNaN(Js.number("1d")), "Java's own suffixes are not numbers in JavaScript");
    }

    @Test
    public void encodesSingleByteTextLikeBtoaAndRejectsTheRest() {
        assertEquals("dXNlcjpwYXNz", Js.btoa("user:pass"));
        assertEquals("/w==", Js.btoa("\u00ff"));
        assertTrue(assertThrows(IllegalStateException.class, () -> Js.btoa("\u015f")).getMessage().startsWith("InvalidCharacterError"), "rejects");
    }

    @Test
    public void comparesValuesLikeStrictEquality() {
        assertTrue(Js.same(null, null), "null === undefined in the subset");
        assertTrue(Js.same(2L, 2.0), "2 === 2.0");
        assertTrue(Js.same(new BigDecimal("2"), 2L), "JSON numbers compare by value");
        assertTrue(Js.same("a", "a"), "strings");
        assertTrue(!Js.same("2", 2L), "no coercion");
        assertTrue(!Js.same(null, 0L), "null is not 0");
    }

    @Test
    public void readsJsonFieldsAndFailsOnNullLikeJavaScript() {
        assertEquals("t", Js.get(mapOf("token", "t"), "token"));
        assertNull(Js.get(mapOf("token", "t"), "other"));
        assertNull(Js.get(listOf(1), "token"));
        assertEquals("Cannot read properties of null (reading 'token')", assertThrows(IllegalStateException.class, () -> Js.get(null, "token")).getMessage());
    }

    @Test
    public void buildsMapsAndListsThatAcceptNull() {
        Map<String, Object> map = Js.map("a", 1L, "b", null);
        assertEquals(Arrays.asList("a", "b"), new ArrayList<>(map.keySet()));
        assertNull(map.get("b"));
        assertEquals(Arrays.asList(1L, null), Js.list(1L, null));
        assertEquals(Arrays.asList(1L, 2L), Js.iterate(listOf(1L, 2L)));
        assertEquals(map, Js.asMap(map));
        assertThrows(IllegalStateException.class, () -> Js.iterate("x"));
        assertThrows(IllegalStateException.class, () -> Js.asMap(listOf()));
    }
}
