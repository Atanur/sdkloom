// sdkloom Java kit: a function from a JSON tree to a typed value.
package dev.sdkloom.runtime;

// @block       json.decoder
// @summary     Turns a parsed JSON value into a typed value, reporting problems with the JSON path.
// @versions    >=11
// @source      [1] https://www.rfc-editor.org/rfc/rfc8259#section-2
// @quote       [1] "A JSON text is a sequence of tokens."
// @retrieved   2026-12-05
// @tests       tests/dev/sdkloom/runtime/JsonTest.java
// @requirement SDKL-JSON-001
@FunctionalInterface
public interface Decoder<T> {
    T decode(Object value, String path);
}
// @end
