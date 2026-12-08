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
// @requirement SDKL-HTTP-013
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

    /** One named part of a typed multipart body: a text field or a file, required unless optional; contentType is what a file takes when the form gives none. */
    public static final class PartSpec {
        private final String name;
        private final boolean file;
        private final boolean optional;
        private final String contentType;

        public PartSpec(String name, boolean file, boolean optional, String contentType) {
            this.name = name;
            this.file = file;
            this.optional = optional;
            this.contentType = contentType;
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

    /**
     * Checks the form against the parts its operation names: every part must be named, a required one present, a text
     * field without a file name and a file with one; each problem is an ArgumentException. Returns the form with the
     * declared content type on files that have none.
     */
    public MultipartForm check(List<PartSpec> specs) {
        List<String> names = new ArrayList<>();
        for (PartSpec spec : specs) {
            names.add(spec.name);
        }
        List<Part> checked = new ArrayList<>();
        for (Part part : parts) {
            PartSpec found = null;
            for (PartSpec spec : specs) {
                if (spec.name.equals(part.name)) {
                    found = spec;
                }
            }
            if (found == null) {
                throw new ArgumentException("multipart part " + part.name + " is not one of " + String.join(", ", names));
            }
            if (found.file && part.filename == null) {
                throw new ArgumentException("multipart part " + part.name + " must be a file");
            }
            if (!found.file && part.filename != null) {
                throw new ArgumentException("multipart part " + part.name + " is a text field, not a file");
            }
            checked.add(part.filename != null && part.contentType == null ? new Part(part.name, part.value, part.filename, found.contentType) : part);
        }
        for (PartSpec spec : specs) {
            boolean present = false;
            for (Part part : parts) {
                present = present || part.name.equals(spec.name);
            }
            if (!spec.optional && !present) {
                throw new ArgumentException("multipart part " + spec.name + " is required");
            }
        }
        return new MultipartForm(checked);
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
