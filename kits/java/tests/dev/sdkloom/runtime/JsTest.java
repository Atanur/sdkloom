// @requirement SDKL-XPILE-001
// @requirement SDKL-HELP-001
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

    @Test
    public void randomUuidMakesDistinctVersion4Uuids() {
        java.util.Set<String> ids = new java.util.HashSet<>();
        for (int i = 0; i < 100; i++) {
            ids.add(Js.randomUUID());
        }
        assertEquals(100, ids.size());
        for (String id : ids) {
            assertEquals(true, id.matches("[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}"));
        }
    }

    @Test
    public void hmacHelpersMatchRfc4231TestCase2AndARequestReadsItsBodyAsText() {
        assertEquals("5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843", Js.hmacSha256Hex("Jefe", "what do ya want for nothing?"));
        assertEquals("W9zBRr9gdU5qBCQmCJV1x1oAPwidJzmDnexYuWTsOEM=", Js.hmacSha256Base64("Jefe", "what do ya want for nothing?"));
        assertEquals("{\"\u00e9\":1}", new HttpRequest("POST", "https://a.example").withBody(Js.utf8("{\"\u00e9\":1}")).text());
        assertEquals("", new HttpRequest("GET", "https://a.example").text());
    }
    private static final String SMILE = "\uD83D\uDE00";

    @Test
    public void stringPositionsCountUtf16UnitsLikeJavaScript() {
        String text = "a" + SMILE + "bc";
        assertEquals(5, text.length());
        assertEquals("bc", Js.slice(text, 3));
        assertEquals("a", Js.slice(text, 0, 1));
        assertEquals("ll", Js.slice("hello", -3, -1));
        assertEquals("", Js.slice("hello", 2, 1));
        assertEquals("hello", Js.slice("hello", -100, 100));
        assertEquals("ello", Js.slice("hello", 1));
    }

    @Test
    public void trimStripsExactlyTheJavaScriptWhiteSpace() {
        assertEquals("x y", Js.trim("\u00a0\ufeff\u2028 x y \u3000\t\n"));
        // U+180E and U+200B are not white space in JavaScript.
        assertEquals(5, Js.trim("\u180e\u200bx\u200b\u180e").length());
    }

    @Test
    public void splitKeepsEveryPieceAndReplaceChangesTheFirstMatchOnly() {
        assertEquals(Arrays.<Object>asList("a", "", "b", ""), Js.split("a,,b,", ","));
        assertEquals(Arrays.<Object>asList(""), Js.split("", ","));
        assertThrows(IllegalStateException.class, () -> Js.split("a", ""));
        assertEquals("MixEd-Case e", Js.replaceFirst("Mixed-Case e", "e", "E"));
        assertEquals("Mixed", Js.replaceFirst("Mixed", "zzz", "y"));
    }

    @Test
    public void sortsStringsByUtf16UnitsAndNumbersByValue() {
        assertEquals(Arrays.<Object>asList("B", "a", "b", SMILE, "\uff61"), Js.sortStrings(Arrays.<Object>asList("b", "\uff61", SMILE, "a", "B")));
        assertEquals(Arrays.<Object>asList(-2L, 1.5, 9L, 10L), Js.sortNumbers(Arrays.<Object>asList(10L, 9L, 1.5, -2L), false));
        assertEquals(Arrays.<Object>asList(10L, 9L, 1.5, -2L), Js.sortNumbers(Arrays.<Object>asList(10L, 9L, 1.5, -2L), true));
        assertThrows(IllegalStateException.class, () -> Js.sortNumbers(Arrays.<Object>asList(1L, "2"), false));
        assertThrows(IllegalStateException.class, () -> Js.join(Arrays.<Object>asList("a", 1L), ","));
        assertEquals("a|b", Js.join(Arrays.<Object>asList("a", "b"), "|"));
    }
}
