// @requirement SDKL-HTTP-007
package dev.sdkloom.runtime;

import static dev.sdkloom.runtime.Assert.assertEquals;
import static dev.sdkloom.runtime.Assert.assertThrows;
import static dev.sdkloom.runtime.TestData.listOf;

import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.util.LinkedHashMap;
import java.util.Map;

public final class FormTest {
    private static String text(Object value) {
        return new String(Form.encode(value), StandardCharsets.UTF_8);
    }

    @Test
    public void sortsFieldsRepeatsListsAndLeavesOutNullFields() {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("scope", listOf("read", "write"));
        body.put("grant_type", "client_credentials");
        body.put("gone", null);
        body.put("client_id", "app 1");
        JsonValue model = () -> body;

        assertEquals("application/x-www-form-urlencoded", Form.TYPE);
        assertEquals("client_id=app+1&grant_type=client_credentials&scope=read&scope=write", text(model));
    }

    @Test
    public void percentEncodesLikeAQueryAndWritesNumbersAndBoolsAsText() {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("a", "a&b=c~d ü");
        body.put("n", 3600L);
        body.put("big", new BigDecimal("9223372036854775807"));
        body.put("on", true);
        body.put("off", false);
        body.put("ratio", 0.5);

        assertEquals("a=a%26b%3Dc%7Ed+%C3%BC&big=9223372036854775807&n=3600&off=false&on=true&ratio=0.5", text(body));
    }

    @Test
    public void refusesWhatIsNotAnObjectAndNestedValues() {
        assertThrows(ArgumentException.class, () -> Form.encode("x"));
        assertThrows(ArgumentException.class, () -> Form.encode(listOf(1)));
        Map<String, Object> nested = new LinkedHashMap<>();
        nested.put("nested", new LinkedHashMap<String, Object>());
        assertThrows(ArgumentException.class, () -> Form.encode(nested));
        Map<String, Object> inList = new LinkedHashMap<>();
        inList.put("nested", listOf(listOf(1)));
        assertThrows(ArgumentException.class, () -> Form.encode(inList));
    }
}
