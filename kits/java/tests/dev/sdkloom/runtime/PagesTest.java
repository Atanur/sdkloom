// @requirement SDKL-PAGE-001
package dev.sdkloom.runtime;

import static dev.sdkloom.runtime.Assert.assertEquals;
import static dev.sdkloom.runtime.Assert.assertThrows;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;

public final class PagesTest {
    @Test
    public void yieldsEveryItemPageByPageUntilNextIsNull() {
        List<String> fetched = new ArrayList<>();
        Iterable<Integer> pages = Pages.iterate(
            "",
            (String cursor) -> {
                fetched.add(cursor);
                return cursor.isEmpty() ? Arrays.asList(1, 2) : cursor.equals("b") ? Arrays.asList(3) : Collections.<Integer>emptyList();
            },
            (List<Integer> page) -> page,
            (String cursor, List<Integer> page, List<Integer> items) -> cursor.isEmpty() ? "b" : cursor.equals("b") ? "c" : null);
        List<Integer> items = new ArrayList<>();
        for (Integer item : pages) {
            items.add(item);
        }

        assertEquals(Arrays.asList(1, 2, 3), items);
        assertEquals(Arrays.asList("", "b", "c"), fetched);
    }

    @Test
    public void fetchesLazilyAndStopsWhenTheCallerStops() {
        List<Integer> calls = new ArrayList<>();
        Iterable<Integer> pages = Pages.iterate(
            0,
            (Integer offset) -> {
                calls.add(offset);
                return Arrays.asList(offset, offset + 1);
            },
            (List<Integer> page) -> page,
            (Integer offset, List<Integer> page, List<Integer> items) -> offset + items.size());
        assertEquals(0, calls.size());
        for (Integer item : pages) {
            if (item == 2) {
                break;
            }
        }
        assertEquals(Arrays.asList(0, 2), calls);
    }

    @Test
    public void anErrorFetchingAPageEndsTheIterationWithThatError() {
        Iterable<Integer> pages = Pages.iterate(
            1,
            (Integer page) -> {
                if (page == 2) {
                    throw new IllegalStateException("page 2 failed");
                }
                return Arrays.asList(page);
            },
            (List<Integer> page) -> page,
            (Integer page, List<Integer> found, List<Integer> items) -> page + 1);
        List<Integer> seen = new ArrayList<>();
        IllegalStateException error = assertThrows(IllegalStateException.class, () -> {
            for (Integer item : pages) {
                seen.add(item);
            }
        });

        assertEquals("page 2 failed", error.getMessage());
        assertEquals(Arrays.asList(1), seen);
    }
}
