// sdkloom Java kit: one route of a MockTransport.
package dev.sdkloom.runtime;

import java.nio.charset.StandardCharsets;
import java.util.AbstractMap;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.function.Predicate;
import java.util.regex.Pattern;

// @block       testing.mock_route
// @summary     Answers requests for one method and path template in order, repeating the last answer, and records them.
// @versions    >=8
// @source      [1] https://www.rfc-editor.org/rfc/rfc3986#section-3.3
// @quote       [1] "The path component contains data, usually organized in hierarchical form, that, along with data in the non-hierarchical query component (Section 3.4), serves to identify a resource within the scope of the URI's scheme and naming authority (if any)."
// @retrieved   2026-12-05
// @tests       tests/dev/sdkloom/runtime/TestingTest.java
// @requirement SDKL-MOCK-002
public final class MockRoute {
    private final MockTransport transport;
    private final String method;
    private final String template;
    private final Predicate<HttpRequest> predicate;
    private final Pattern pattern;
    private final List<Object> answers = new ArrayList<>();
    private final List<HttpRequest> calls = new ArrayList<>();

    MockRoute(MockTransport transport, String method, String template, Predicate<HttpRequest> predicate) {
        this.transport = transport;
        this.method = method;
        this.template = template;
        this.predicate = predicate;
        // {name} matches one segment, {+name} one or more.
        StringBuilder regex = new StringBuilder("^");
        java.util.regex.Matcher placeholder = Pattern.compile("\\{([^{}]+)\\}").matcher(template);
        int last = 0;
        while (placeholder.find()) {
            regex.append(Pattern.quote(template.substring(last, placeholder.start())));
            regex.append(placeholder.group(1).startsWith("+") ? ".+" : "[^/]+");
            last = placeholder.end();
        }
        regex.append(Pattern.quote(template.substring(last)));
        this.pattern = Pattern.compile(regex.append("$").toString());
    }

    /** Whether the route has an answer yet. */
    synchronized boolean answered() {
        return !answers.isEmpty();
    }

    boolean matches(HttpRequest request) {
        return request.method().equals(method) && pattern.matcher(MockTransport.pathOf(request.url())).matches() && predicate.test(request);
    }

    /** Adds a JSON answer; pass null json for an empty body. Answers are used in order; the last one repeats. */
    public synchronized MockRoute replyJson(int status, Object json) {
        if (json == null) {
            answers.add(new HttpResponse(status, Collections.<Map.Entry<String, String>>emptyList(), new byte[0]));
        } else {
            answers.add(new HttpResponse(status, Collections.<Map.Entry<String, String>>singletonList(new AbstractMap.SimpleImmutableEntry<>("content-type", "application/json")), Json.encode(json)));
        }
        return this;
    }

    public synchronized MockRoute replyBytes(int status, byte[] body) {
        answers.add(new HttpResponse(status, Collections.<Map.Entry<String, String>>emptyList(), body));
        return this;
    }

    /** Answers with an event stream: text in the event-stream format. */
    public synchronized MockRoute replyEvents(int status, String events) {
        answers.add(new HttpResponse(status, Collections.<Map.Entry<String, String>>singletonList(new AbstractMap.SimpleImmutableEntry<>("content-type", "text/event-stream")), events.getBytes(StandardCharsets.UTF_8)));
        return this;
    }

    public synchronized MockRoute replyText(int status, String body) {
        return replyBytes(status, body.getBytes(StandardCharsets.UTF_8));
    }

    public synchronized MockRoute replyError(RuntimeException error) {
        answers.add(error);
        return this;
    }

    /** A new route for the same operation that only answers requests matching the predicate. */
    public MockRoute narrow(Predicate<HttpRequest> narrower) {
        return transport.route(method, template, narrower);
    }

    public synchronized List<HttpRequest> calls() {
        return Collections.unmodifiableList(new ArrayList<>(calls));
    }

    HttpResponse answer(HttpRequest request) {
        Object answer;
        synchronized (this) {
            calls.add(request);
            if (answers.isEmpty()) {
                throw new AssertionError("mock for " + method + " " + template + " has no answer");
            }
            answer = answers.get(Math.min(calls.size(), answers.size()) - 1);
        }
        if (answer instanceof RuntimeException) {
            throw (RuntimeException) answer;
        }
        return (HttpResponse) answer;
    }
}
// @end
