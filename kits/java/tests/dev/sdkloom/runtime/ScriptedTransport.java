// A transport for the retry and redirect tests: answers from a script (a response or a TransportException per call; the last entry repeats) and records the requests.
package dev.sdkloom.runtime;

import static dev.sdkloom.runtime.TestData.entry;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;

final class ScriptedTransport implements Transport {
    private final List<Object> script;
    private final List<HttpRequest> requests = new ArrayList<>();
    private boolean closed;

    ScriptedTransport(Object... script) {
        this.script = new ArrayList<>();
        Collections.addAll(this.script, script);
    }

    static HttpResponse reply(int status, String... headerPairs) {
        List<Map.Entry<String, String>> headers = new ArrayList<>();
        for (int i = 0; i < headerPairs.length; i += 2) {
            headers.add(entry(headerPairs[i], headerPairs[i + 1]));
        }
        return new HttpResponse(status, headers, new byte[0]);
    }

    @Override
    public synchronized HttpResponse send(HttpRequest request, SendOptions options) {
        requests.add(request);
        Object next = script.get(Math.min(requests.size(), script.size()) - 1);
        if (next instanceof TransportException) {
            throw (TransportException) next;
        }
        return (HttpResponse) next;
    }

    @Override
    public synchronized void close() {
        closed = true;
    }

    synchronized boolean closed() {
        return closed;
    }

    synchronized List<HttpRequest> requests() {
        return new ArrayList<>(requests);
    }
}
