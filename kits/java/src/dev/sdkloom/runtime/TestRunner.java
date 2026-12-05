// sdkloom Java kit: runs @Test methods without a test library.
package dev.sdkloom.runtime;

import java.io.PrintStream;
import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.lang.reflect.Modifier;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.List;

// @block       testing.runner
// @summary     Runs every public @Test method of the given classes on a fresh instance, prints one line per test and a summary, and exits non-zero on failure.
// @versions    >=11
// @source      [1] https://docs.oracle.com/en/java/javase/11/docs/api/java.base/java/lang/reflect/Method.html#invoke(java.lang.Object,java.lang.Object...)
// @quote       [1] "Invokes the underlying method represented by this Method object, on the specified object with the specified parameters."
// @retrieved   2026-12-05
// @tests       tests/dev/sdkloom/runtime/TestingTest.java
// @requirement SDKL-MOCK-002
public final class TestRunner {
    private TestRunner() {
    }

    /** Usage: java dev.sdkloom.runtime.TestRunner com.acme.FirstTest com.acme.SecondTest */
    public static void main(String[] args) throws ClassNotFoundException {
        List<Class<?>> classes = new ArrayList<>();
        for (String name : args) {
            classes.add(Class.forName(name));
        }
        int failures = run(classes, System.out);
        System.exit(failures == 0 ? 0 : 1);
    }

    /** Runs the tests and returns the number of failures. */
    public static int run(List<Class<?>> classes, PrintStream out) {
        int total = 0;
        int failures = 0;
        for (Class<?> type : classes) {
            List<Method> methods = new ArrayList<>(Arrays.asList(type.getMethods()));
            methods.removeIf((method) -> !method.isAnnotationPresent(Test.class) || Modifier.isStatic(method.getModifiers()) || method.getParameterCount() != 0);
            methods.sort(Comparator.comparing(Method::getName));
            for (Method method : methods) {
                total++;
                String label = type.getSimpleName() + "." + method.getName();
                try {
                    method.invoke(type.getDeclaredConstructor().newInstance());
                    out.println("ok " + label);
                } catch (InvocationTargetException error) {
                    failures++;
                    out.println("FAIL " + label + ": " + error.getCause());
                } catch (ReflectiveOperationException error) {
                    failures++;
                    out.println("FAIL " + label + ": cannot run (" + error + ")");
                }
            }
        }
        out.println("Ran " + total + " test" + (total == 1 ? "" : "s"));
        out.println(failures == 0 ? "OK" : "FAILED (failures=" + failures + ")");
        return failures;
    }
}
// @end
