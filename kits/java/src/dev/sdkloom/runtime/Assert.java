// sdkloom Java kit: assertions for SDK tests.
package dev.sdkloom.runtime;

import java.util.Arrays;
import java.util.Objects;

// @block       testing.assert
// @summary     The few assertions SDK tests need, with messages that show expected and actual values.
// @versions    >=11
// @source      [1] https://docs.oracle.com/en/java/javase/11/docs/api/java.base/java/lang/reflect/Method.html#invoke(java.lang.Object,java.lang.Object...)
// @quote       [1] "Invokes the underlying method represented by this Method object, on the specified object with the specified parameters."
// @retrieved   2026-12-05
// @tests       tests/dev/sdkloom/runtime/TestingTest.java
// @requirement SDKL-MOCK-002
public final class Assert {
    /** Code that is expected to throw. */
    @FunctionalInterface
    public interface Action {
        void run() throws Exception;
    }

    private Assert() {
    }

    public static void assertEquals(Object expected, Object actual) {
        boolean same = expected instanceof byte[] && actual instanceof byte[]
            ? Arrays.equals((byte[]) expected, (byte[]) actual)
            : Objects.equals(expected, actual);
        if (!same) {
            throw new AssertionError("expected " + show(expected) + " but got " + show(actual));
        }
    }

    public static void assertTrue(boolean condition, String message) {
        if (!condition) {
            throw new AssertionError(message);
        }
    }

    public static void assertTrue(boolean condition) {
        assertTrue(condition, "expected true");
    }

    public static void assertNull(Object value) {
        if (value != null) {
            throw new AssertionError("expected null but got " + show(value));
        }
    }

    public static <T extends Throwable> T assertThrows(Class<T> type, Action action) {
        try {
            action.run();
        } catch (Throwable error) {
            if (type.isInstance(error)) {
                return type.cast(error);
            }
            throw new AssertionError("expected " + type.getSimpleName() + " but got " + error, error);
        }
        throw new AssertionError("expected " + type.getSimpleName() + " but nothing was thrown");
    }

    private static String show(Object value) {
        if (value instanceof String) {
            return Json.write(value);
        }
        if (value instanceof byte[]) {
            return Arrays.toString((byte[]) value);
        }
        return String.valueOf(value);
    }
}
// @end
