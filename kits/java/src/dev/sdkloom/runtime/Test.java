// sdkloom Java kit: marks a test method for TestRunner.
package dev.sdkloom.runtime;

import java.lang.annotation.ElementType;
import java.lang.annotation.Retention;
import java.lang.annotation.RetentionPolicy;
import java.lang.annotation.Target;

// @block       testing.test_annotation
// @summary     Marks a public no-argument method as a test for TestRunner, so SDK tests need no test library.
// @versions    >=11
// @source      [1] https://docs.oracle.com/en/java/javase/11/docs/api/java.base/java/lang/reflect/Method.html#invoke(java.lang.Object,java.lang.Object...)
// @quote       [1] "Invokes the underlying method represented by this Method object, on the specified object with the specified parameters."
// @retrieved   2026-12-05
// @tests       tests/dev/sdkloom/runtime/TestingTest.java
// @requirement SDKL-MOCK-002
@Retention(RetentionPolicy.RUNTIME)
@Target(ElementType.METHOD)
public @interface Test {
}
// @end
