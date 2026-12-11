// sdkloom Java kit: a secret the SDK user gives as text or as a provider function.
package dev.sdkloom.runtime;

// @block       pipeline.credential
// @summary     A middleware config secret given as a function; it is called before every request the middleware handles, and a failure names the middleware and field, never the value.
// @versions    >=8
// @source      [1] https://docs.oracle.com/en/java/javase/11/docs/api/java.base/java/lang/FunctionalInterface.html
// @quote       [1] "An informative annotation type used to indicate that an interface type declaration is intended to be a functional interface"
// @retrieved   2026-12-11
// @tests       tests/dev/sdkloom/runtime/CredentialTest.java
// @requirement SDKL-PIPE-001
@FunctionalInterface
public interface Credential {
    /** The current secret text, e.g. a token fetched from a vault or a workload identity. */
    String get() throws Exception;

    /** A credential that always gives the same text (null stays null: an absent optional value). */
    static Credential of(String text) {
        return text == null ? null : new Fixed(text);
    }

    /** Calls the provider; any failure becomes a CredentialException naming the middleware and field. */
    default String resolve(String middleware, String field) {
        String text;
        try {
            text = get();
        } catch (Exception error) {
            throw new CredentialException(middleware, field, error);
        }
        if (text == null) {
            throw new CredentialException(middleware, field, null);
        }
        return text;
    }

    /** Fixed text; its toString never shows it. */
    final class Fixed implements Credential {
        private final String text;

        Fixed(String text) {
            this.text = text;
        }

        @Override
        public String get() {
            return text;
        }

        @Override
        public String toString() {
            return Headers.REDACTED;
        }
    }
}
// @end
