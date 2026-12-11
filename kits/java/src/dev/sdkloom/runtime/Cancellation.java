// sdkloom Java kit: a token that stops a call.
package dev.sdkloom.runtime;

import java.util.ArrayList;
import java.util.List;

// @block       client.cancellation
// @summary     A cancellation token: cancel() from any thread; the call checks isCancelled() before each attempt and a retry's wait is cut short by interrupting the waiting thread. A cancelled call fails with a TransportException whose reason is "cancelled".
// @versions    >=8
// @source      [1] https://docs.oracle.com/javase/8/docs/api/java/lang/Thread.html
// @quote       [1] "Interrupts this thread."
// @retrieved   2026-12-11
// @tests       tests/dev/sdkloom/runtime/RetryTest.java
// @requirement SDKL-LIFE-002
public final class Cancellation {
    /** Ends an onCancel registration. */
    public interface Registration extends AutoCloseable {
        @Override
        void close();
    }

    private final List<Runnable> listeners = new ArrayList<>();
    private volatile boolean cancelled;

    /** A token that is not cancelled. */
    public Cancellation() {
    }

    /** Cancels the call; later calls do nothing. */
    public void cancel() {
        synchronized (this) {
            if (cancelled) {
                return;
            }
            cancelled = true;
            // Run under the lock so close() of a registration returns only after its listener ran.
            for (Runnable listener : listeners) {
                listener.run();
            }
        }
    }

    public boolean isCancelled() {
        return cancelled;
    }

    /** Throws the cancellation error when cancelled. */
    public void throwIfCancelled() {
        if (cancelled) {
            throw TransportException.cancelled(null);
        }
    }

    /** Runs listener on cancel (at once when already cancelled) until the registration is closed. */
    public Registration onCancel(Runnable listener) {
        synchronized (this) {
            if (cancelled) {
                listener.run();
                return () -> { };
            }
            listeners.add(listener);
        }
        return () -> {
            synchronized (this) {
                listeners.remove(listener);
            }
        };
    }
}
// @end
