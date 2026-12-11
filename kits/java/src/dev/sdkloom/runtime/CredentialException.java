// sdkloom Java kit: a credential provider failed.
package dev.sdkloom.runtime;

/** A credential provider threw or gave no text. The message names the middleware and field, never a secret value. */
public final class CredentialException extends RuntimeException {
    private static final long serialVersionUID = 1L;

    CredentialException(String middleware, String field, Throwable cause) {
        super("credential provider for " + middleware + "." + field + " failed" + (cause == null ? ": it returned no value" : ": " + cause.getClass().getName()), cause);
    }
}
