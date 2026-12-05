// sdkloom Java kit: a typed mock for one operation.
package dev.sdkloom.runtime;

import java.util.List;
import java.util.function.Function;
import java.util.function.Predicate;

// @block       testing.operation_mock
// @summary     A typed mock for one operation: returns() turns values into their wire form and checks them against the response type, fails() and raises() simulate errors, calls() records requests.
// @versions    >=11
// @source      [1] https://www.rfc-editor.org/rfc/rfc3986#section-3.3
// @quote       [1] "The path component contains data, usually organized in hierarchical form, that, along with data in the non-hierarchical query component (Section 3.4), serves to identify a resource within the scope of the URI's scheme and naming authority (if any)."
// @retrieved   2026-12-05
// @tests       tests/dev/sdkloom/runtime/TestingTest.java
// @requirement SDKL-MOCK-002
public final class OperationMock {
    private final String name;
    private final MockRoute route;
    private final Decoder<?> decode;
    private final Function<Object, Object> encode;

    /** encode turns a value given to returns() into its JSON tree, e.g. adding a union tag; null when no help is needed. */
    public OperationMock(String name, MockRoute route, Decoder<?> decode, Function<Object, Object> encode) {
        this.name = name;
        this.route = route;
        this.decode = decode;
        this.encode = encode;
    }

    public OperationMock(String name, MockRoute route, Decoder<?> decode) {
        this(name, route, decode, null);
    }

    public String name() {
        return name;
    }

    /** Answers with a success; the value is checked against the operation's response type first. */
    public OperationMock returns(Object value) {
        if (value instanceof byte[]) {
            route.replyBytes(200, (byte[]) value);
            return this;
        }
        Object wire = value == null || encode == null ? value : encode.apply(value);
        if (wire != null && decode != null) {
            decode.decode(Json.parse(Json.write(wire)), "$");
        }
        route.replyJson(200, wire);
        return this;
    }

    /** Answers with an HTTP error status and no body. */
    public OperationMock fails(int status) {
        route.replyJson(status, null);
        return this;
    }

    /** Answers with an HTTP error status and a JSON body. */
    public OperationMock fails(int status, Object body) {
        route.replyJson(status, body);
        return this;
    }

    /** Makes the call fail without a response, e.g. new TransportException("timeout", null). */
    public OperationMock raises(RuntimeException error) {
        route.replyError(error);
        return this;
    }

    /** Reads naturally between answers: mock.getPayment().fails(503).then().returns(value). */
    public OperationMock then() {
        return this;
    }

    /** A mock for the same operation that only answers requests matching the predicate. */
    public OperationMock when(Predicate<HttpRequest> predicate) {
        return new OperationMock(name, route.narrow(predicate), decode, encode);
    }

    public List<HttpRequest> calls() {
        return route.calls();
    }
}
// @end
