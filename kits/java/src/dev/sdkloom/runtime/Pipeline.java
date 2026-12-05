// sdkloom Java kit: running middleware in order.
package dev.sdkloom.runtime;

import java.util.List;

// @block       pipeline.run
// @summary     Runs middleware in order around the transport; each middleware may call next zero or more times.
// @versions    >=11
// @source      [1] https://www.rfc-editor.org/rfc/rfc9110#section-15.5
// @quote       [1] "The 4xx (Client Error) class of status code indicates that the client seems to have erred."
// @retrieved   2026-12-05
// @tests       tests/dev/sdkloom/runtime/ClientTest.java
// @requirement SDKL-PIPE-001
public final class Pipeline {
    private Pipeline() {
    }

    public static HttpResponse run(List<MiddlewareEntry> entries, Context base, HttpRequest request, Next last) {
        return step(entries, base, 0, last).call(request);
    }

    private static Next step(List<MiddlewareEntry> entries, Context base, int index, Next last) {
        if (index >= entries.size()) {
            return last;
        }
        return (current) -> entries.get(index).run(current, step(entries, base, index + 1, last), base);
    }
}
// @end
