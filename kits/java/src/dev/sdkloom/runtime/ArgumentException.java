// sdkloom Java kit: a call argument the SDK cannot send.
package dev.sdkloom.runtime;

// @block       http.argument_error
// @summary     A call argument the SDK cannot send (a missing path parameter, a path parameter of "." or ".."), reported before any request is made.
// @versions    >=8
// @source      [1] https://docs.oracle.com/javase/8/docs/api/java/lang/IllegalArgumentException.html
// @quote       [1] "Thrown to indicate that a method has been passed an illegal or inappropriate argument."
// @retrieved   2026-12-05
// @tests       tests/dev/sdkloom/runtime/HttpTest.java
// @requirement SDKL-HTTP-002
public final class ArgumentException extends IllegalArgumentException {
    private static final long serialVersionUID = 1L;

    public ArgumentException(String message) {
        super(message);
    }

    /** The name the other languages use for this error. */
    public String name() {
        return "ArgumentError";
    }
}
// @end
