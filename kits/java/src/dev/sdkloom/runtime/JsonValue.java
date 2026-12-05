// sdkloom Java kit: values that know their JSON form.
package dev.sdkloom.runtime;

// @block       json.value
// @summary     Implemented by generated models: toJson() returns the plain JSON tree (maps, lists, strings, numbers, booleans, null).
// @versions    >=11
// @source      [1] https://www.rfc-editor.org/rfc/rfc8259#section-2
// @quote       [1] "A JSON text is a sequence of tokens."
// @retrieved   2026-12-05
// @tests       tests/dev/sdkloom/runtime/JsonTest.java
// @requirement SDKL-JSON-001
public interface JsonValue {
    Object toJson();
}
// @end
