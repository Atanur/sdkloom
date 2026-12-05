// @requirement SDKL-HTTP-005
package dev.sdkloom.runtime;

import static dev.sdkloom.runtime.Assert.assertEquals;

import java.nio.charset.StandardCharsets;

public final class MultipartFormTest {
    @Test
    public void encodesFieldsAndFilesInOrderWithDispositionsAndTheClosingBoundary() {
        MultipartForm form = new MultipartForm().field("title", "Q4 \u00fc").file("report", "q4 \"final\".csv", "text/csv", "a,b\r\n1,2".getBytes(StandardCharsets.UTF_8));

        assertEquals(
            "--b0undary\r\nContent-Disposition: form-data; name=\"title\"\r\n\r\nQ4 \u00fc\r\n"
                + "--b0undary\r\nContent-Disposition: form-data; name=\"report\"; filename=\"q4 %22final%22.csv\"\r\nContent-Type: text/csv\r\n\r\na,b\r\n1,2\r\n"
                + "--b0undary--\r\n",
            new String(form.encode("b0undary"), StandardCharsets.UTF_8));
    }

    @Test
    public void aFormIsImmutableAndBoundariesAreRandom() {
        MultipartForm empty = new MultipartForm();
        MultipartForm one = empty.field("a", "1");

        assertEquals(0, empty.parts().size());
        assertEquals(1, one.parts().size());
        assertEquals(true, MultipartForm.boundary().matches("sdkloom-[0-9a-f-]{36}"));
        assertEquals(false, MultipartForm.boundary().equals(MultipartForm.boundary()));
    }
}
