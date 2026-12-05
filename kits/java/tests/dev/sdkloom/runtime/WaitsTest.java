// @requirement SDKL-WAIT-001
package dev.sdkloom.runtime;

import static dev.sdkloom.runtime.Assert.assertEquals;
import static dev.sdkloom.runtime.Assert.assertThrows;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedList;
import java.util.List;

public final class WaitsTest {
    @Test
    public void pollsOnTheClockUntilDoneAndReturnsADoneResultWithoutPolling() {
        FakeClock clock = new FakeClock();
        LinkedList<String> states = new LinkedList<>(Arrays.asList("running", "running", "done"));
        List<String> polled = new ArrayList<>();
        String result = Waits.until("pending", (String current) -> {
            String status = states.removeFirst();
            polled.add(status);
            return status;
        }, "done"::equals, clock, 500, 10000);
        String immediate = Waits.until("done", (String current) -> {
            throw new AssertionError("polled");
        }, "done"::equals, clock, 500, 10000);

        assertEquals("done", result);
        assertEquals(Arrays.asList("running", "running", "done"), polled);
        assertEquals(1500L, clock.now());
        assertEquals("done", immediate);
    }

    @Test
    public void throwsWaitTimeoutExceptionKeepingTheLastResult() {
        FakeClock clock = new FakeClock();
        int[] polls = {0};
        Waits.WaitTimeoutException error = assertThrows(Waits.WaitTimeoutException.class, () -> Waits.until("pending", (String current) -> "running " + (++polls[0]), (String current) -> false, clock, 400, 1000));

        assertEquals("running 2", error.last());
        assertEquals("WaitTimeoutError", error.name());
        assertEquals(800L, clock.now());
    }
}
