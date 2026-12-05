// sdkloom Java kit: the error for data that does not match the expected type.
package dev.sdkloom.runtime;

// @block       json.decode_error
// @summary     Thrown when JSON is malformed or does not match the expected type; the message names the JSON path.
// @versions    >=11
// @source      [1] https://www.rfc-editor.org/rfc/rfc8259#section-2
// @quote       [1] "A JSON text is a sequence of tokens."
// @retrieved   2026-12-05
// @tests       tests/dev/sdkloom/runtime/JsonTest.java
// @requirement SDKL-JSON-001
public final class DecodeException extends RuntimeException {
    private static final long serialVersionUID = 1L;
    private final String path;

    public DecodeException(String path, String message) {
        super(path + ": " + message);
        this.path = path;
    }

    /** Where the problem is, e.g. "$.items[2].amount". */
    public String path() {
        return path;
    }
}
// @end
