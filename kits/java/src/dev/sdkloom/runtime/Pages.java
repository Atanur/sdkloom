// sdkloom Java kit: iterating over every item of a paginated operation.
package dev.sdkloom.runtime;

import java.util.Collections;
import java.util.Iterator;
import java.util.List;
import java.util.NoSuchElementException;
import java.util.function.Function;

// @block       pagination.iterate
// @summary     Walks the pages of a paginated operation lazily: fetches a page, yields its items, asks for the next call's parameters (null ends), so callers write one for-each loop.
// @versions    >=8
// @source      [1] https://docs.oracle.com/javase/8/docs/api/java/util/Iterator.html
// @quote       [1] "An iterator over a collection."
// @retrieved   2026-12-05
// @tests       tests/dev/sdkloom/runtime/PagesTest.java
// @requirement SDKL-PAGE-001
public final class Pages {
    private Pages() {
    }

    /** The parameters of the next call, or null after the last page. */
    @FunctionalInterface
    public interface NextPage<P, R, T> {
        P next(P params, R page, List<T> items);
    }

    /** Every item of every page, fetched one page at a time as the caller iterates; each iterator starts again. */
    public static <P, R, T> Iterable<T> iterate(P first, Function<P, R> fetch, Function<R, List<T>> items, NextPage<P, R, T> next) {
        return () -> new Iterator<T>() {
            private P params = first;
            private Iterator<T> current = Collections.<T>emptyIterator();

            @Override
            public boolean hasNext() {
                while (!current.hasNext() && params != null) {
                    R page = fetch.apply(params);
                    List<T> found = items.apply(page);
                    params = next.next(params, page, found);
                    current = found.iterator();
                }
                return current.hasNext();
            }

            @Override
            public T next() {
                if (!hasNext()) {
                    throw new NoSuchElementException();
                }
                return current.next();
            }
        };
    }
}
// @end
