// sdkloom Java kit: a transport for tests.
package dev.sdkloom.runtime;

import java.net.URI;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.function.Predicate;

// @block       testing.mock_transport
// @summary     A transport for tests: answers requests from routes registered by method and path template, records every call and fails requests no route answers.
// @versions    >=8
// @source      [1] https://www.rfc-editor.org/rfc/rfc3986#section-3.3
// @quote       [1] "The path component contains data, usually organized in hierarchical form, that, along with data in the non-hierarchical query component (Section 3.4), serves to identify a resource within the scope of the URI's scheme and naming authority (if any)."
// @retrieved   2026-12-05
// @tests       tests/dev/sdkloom/runtime/TestingTest.java
// @requirement SDKL-MOCK-001
public final class MockTransport implements Transport {
    private final List<MockRoute> routes = new ArrayList<>();
    private final List<HttpRequest> calls = new ArrayList<>();

    /** A mock with no routes. */
    public MockTransport() {
    }

    public synchronized MockRoute route(String method, String template) {
        return route(method, template, (request) -> true);
    }

    public synchronized MockRoute route(String method, String template, Predicate<HttpRequest> predicate) {
        MockRoute route = new MockRoute(this, method, template, predicate);
        routes.add(route);
        return route;
    }

    public synchronized List<HttpRequest> calls() {
        return Collections.unmodifiableList(new ArrayList<>(calls));
    }

    static String pathOf(String url) {
        return URI.create(url).getRawPath();
    }

    /** Routes added later take priority, and a route with answers beats one without. */
    @Override
    public HttpResponse send(HttpRequest request, SendOptions options) {
        MockRoute match = null;
        synchronized (this) {
            calls.add(request);
            MockRoute first = null;
            for (int i = routes.size() - 1; i >= 0 && match == null; i--) {
                MockRoute route = routes.get(i);
                if (route.matches(request)) {
                    first = first == null ? route : first;
                    match = route.answered() ? route : null;
                }
            }
            match = match == null ? first : match;
        }
        if (match == null) {
            throw new AssertionError("no mock for " + request.method() + " " + pathOf(request.url()));
        }
        return match.answer(request);
    }
}
// @end
