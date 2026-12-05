// sdkloom Java kit: which operation a middleware is running for.
package dev.sdkloom.runtime;

// @block       context.operation
// @summary     The name, method and path template of the operation being called.
// @versions    >=11
// @source      [1] https://www.rfc-editor.org/rfc/rfc9110#section-15.5
// @quote       [1] "The 4xx (Client Error) class of status code indicates that the client seems to have erred."
// @retrieved   2026-12-05
// @tests       tests/dev/sdkloom/runtime/ClientTest.java
// @requirement SDKL-PIPE-001
public final class OperationInfo {
    private final String name;
    private final String method;
    private final String path;

    public OperationInfo(String name, String method, String path) {
        this.name = name;
        this.method = method;
        this.path = path;
    }

    public String name() {
        return name;
    }

    public String method() {
        return method;
    }

    public String path() {
        return path;
    }
}
// @end
