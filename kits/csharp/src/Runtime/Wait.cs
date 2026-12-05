// sdkloom C# kit: waiting for a long-running operation.

using System;
using System.Threading;
using System.Threading.Tasks;

namespace Sdkloom.Runtime
{
    // @block       lro.wait
    // @summary     Waits for a long-running operation: polls until the result says the work is done, sleeping on the client's clock between polls, observes cancellation, and throws WaitTimeoutException when the next poll would come after the deadline.
    // @versions    >=3
    // @source      [1] https://www.rfc-editor.org/rfc/rfc9110#section-15.3.3
    // @quote       [1] "The 202 (Accepted) status code indicates that the request has been accepted for processing, but the processing has not been completed."
    // @retrieved   2026-12-06
    // @tests       tests/WaitTests.cs
    // @requirement SDKL-WAIT-001

    /// <summary>The work did not finish within the wait's timeout; Last is the last result read.</summary>
    public sealed class WaitTimeoutException : SdkException
    {
        public WaitTimeoutException(string message, object? last)
            : base(message)
        {
            Last = last;
        }

        public object? Last { get; }

        public override string Name => "WaitTimeoutError";
    }

    /// <summary>Waiting for long-running operations.</summary>
    public static class Waits
    {
        /// <summary>Polls until done(result); the first result comes from starting the work.</summary>
        public static async Task<T> Until<T>(T first, Func<T, CancellationToken, Task<T>> poll, Func<T, bool> done, IClock clock, long intervalMs, long timeoutMs, CancellationToken cancellationToken = default)
        {
            var deadline = clock.Now() + timeoutMs;
            var current = first;
            while (!done(current))
            {
                if (clock.Now() + intervalMs > deadline)
                {
                    throw new WaitTimeoutException("the work did not finish within " + timeoutMs + " ms", current);
                }

                cancellationToken.ThrowIfCancellationRequested();
                await clock.Sleep(intervalMs, cancellationToken).ConfigureAwait(false);
                current = await poll(current, cancellationToken).ConfigureAwait(false);
            }

            return current;
        }
    }

    // @end
}
