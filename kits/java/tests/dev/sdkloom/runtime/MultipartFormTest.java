// @requirement SDKL-HTTP-005
// @requirement SDKL-HTTP-013
package dev.sdkloom.runtime;

import static dev.sdkloom.runtime.Assert.assertEquals;
import static dev.sdkloom.runtime.Assert.assertThrows;

import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.List;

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

    private static final List<MultipartForm.PartSpec> PARTS = Arrays.asList(new MultipartForm.PartSpec("caption", false, true, null), new MultipartForm.PartSpec("file", true, false, "text/csv"));

    private static String problem(MultipartForm form) {
        return assertThrows(ArgumentException.class, () -> form.check(PARTS)).getMessage();
    }

    @Test
    public void aTypedFormIsCheckedRequiredPartsFilesAndFieldsAndUnknownParts() {
        MultipartForm ok = new MultipartForm().file("file", "a.csv", "text/csv", new byte[0]);

        ok.check(PARTS);
        assertEquals("multipart part file is required", problem(new MultipartForm().field("caption", "x")));
        assertEquals("multipart part extra is not one of caption, file", problem(ok.field("extra", "x")));
        assertEquals("multipart part file must be a file", problem(new MultipartForm().field("file", "x")));
        assertEquals("multipart part caption is a text field, not a file", problem(new MultipartForm().file("caption", "c.txt", "text/plain", new byte[0]).file("file", "a.csv", "text/csv", new byte[0])));
    }

    @Test
    public void aFileWithoutAContentTypeTakesTheOneItsPartDeclares() {
        MultipartForm form = new MultipartForm().file("file", "a.csv", null, new byte[0]);

        assertEquals("text/csv", form.check(PARTS).parts().get(0).contentType());
        assertEquals("text/plain", new MultipartForm().file("file", "a.csv", "text/plain", new byte[0]).check(PARTS).parts().get(0).contentType());
    }
}
