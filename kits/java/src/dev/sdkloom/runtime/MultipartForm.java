// sdkloom Java kit: multipart/form-data request bodies.
package dev.sdkloom.runtime;

import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.UUID;

// @block       http.multipart
// @summary     A multipart/form-data body (RFC 7578) built from text fields and files, immutable; encoded with a random boundary, one part per field with a Content-Disposition naming it (and the file name for files), quotes and line breaks in names percent-encoded.
// @versions    >=8
// @source      [1] https://www.rfc-editor.org/rfc/rfc7578#section-4.2
// @quote       [1] "Each part MUST contain a Content-Disposition header field"
// @source      [2] https://www.rfc-editor.org/rfc/rfc7578#section-4.1
// @quote       [2] "As with other multipart types, the parts are delimited with a boundary delimiter"
// @retrieved   2026-12-06
// @tests       tests/dev/sdkloom/runtime/MultipartFormTest.java
// @requirement SDKL-HTTP-005
public final class MultipartForm {
    /** One part: a text field, or a file when filename is set. */
    public static final class Part {
        private final String name;
        private final byte[] value;
        private final String filename;
        private final String contentType;

        Part(String name, byte[] value, String filename, String contentType) {
            this.name = name;
            this.value = value.clone();
            this.filename = filename;
            this.contentType = contentType;
        }

        public String name() {
            return name;
        }

        public byte[] value() {
            return value.clone();
        }

        public String filename() {
            return filename;
        }

        public String contentType() {
            return contentType;
        }
    }

    private final List<Part> parts;

    public MultipartForm() {
        this(Collections.<Part>emptyList());
    }

    private MultipartForm(List<Part> parts) {
        this.parts = Collections.unmodifiableList(parts);
    }

    public List<Part> parts() {
        return parts;
    }

    /** A copy with a text field added. */
    public MultipartForm field(String name, String value) {
        return with(new Part(name, value.getBytes(StandardCharsets.UTF_8), null, null));
    }

    /** A copy with a file added. */
    public MultipartForm file(String name, String filename, String contentType, byte[] data) {
        return with(new Part(name, data, filename, contentType));
    }

    private MultipartForm with(Part part) {
        List<Part> next = new ArrayList<>(parts);
        next.add(part);
        return new MultipartForm(next);
    }

    private static String quoted(String text) {
        return "\"" + text.replace("\"", "%22").replace("\r", "%0D").replace("\n", "%0A") + "\"";
    }

    /** The body bytes for this boundary. */
    public byte[] encode(String boundary) {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        for (Part part : parts) {
            StringBuilder head = new StringBuilder("--").append(boundary).append("\r\nContent-Disposition: form-data; name=").append(quoted(part.name));
            if (part.filename != null) {
                head.append("; filename=").append(quoted(part.filename)).append("\r\nContent-Type: ").append(part.contentType == null ? "application/octet-stream" : part.contentType);
            }
            byte[] text = head.append("\r\n\r\n").toString().getBytes(StandardCharsets.UTF_8);
            out.write(text, 0, text.length);
            out.write(part.value, 0, part.value.length);
            out.write('\r');
            out.write('\n');
        }
        byte[] end = ("--" + boundary + "--\r\n").getBytes(StandardCharsets.UTF_8);
        out.write(end, 0, end.length);
        return out.toByteArray();
    }

    /** A random boundary. */
    public static String boundary() {
        return "sdkloom-" + UUID.randomUUID();
    }
}
// @end
