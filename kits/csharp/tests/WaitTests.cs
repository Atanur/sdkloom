// @requirement SDKL-WAIT-001
using System.Collections.Generic;
using System.Threading.Tasks;

namespace Sdkloom.Runtime.Tests
{
    public static class WaitTests
    {
        public static async Task PollsOnTheClockUntilDoneAndReturnsADoneResultWithoutPolling()
        {
            var clock = new FakeClock();
            var states = new Queue<string>(new[] { "running", "running", "done" });
            var polled = new List<string>();
            var result = await Waits.Until("pending", (current, token) =>
            {
                var status = states.Dequeue();
                polled.Add(status);
                return Task.FromResult(status);
            }, current => current == "done", clock, 500, 10000).ConfigureAwait(false);
            var immediate = await Waits.Until("done", (current, token) => throw new System.InvalidOperationException("polled"), current => current == "done", clock, 500, 10000).ConfigureAwait(false);

            Check.Equal("done", result);
            Check.Equal("running,running,done", string.Join(",", polled));
            Check.Equal(1500L, clock.Now());
            Check.Equal("done", immediate);
        }

        public static async Task ThrowsWaitTimeoutExceptionKeepingTheLastResult()
        {
            var clock = new FakeClock();
            var polls = 0;
            var error = await Check.ThrowsAsync<WaitTimeoutException>(() => Waits.Until("pending", (current, token) => Task.FromResult("running " + ++polls), current => false, clock, 400, 1000)).ConfigureAwait(false);

            Check.Equal("running 2", (string?)error.Last);
            Check.Equal("WaitTimeoutError", error.Name);
            Check.Equal(800L, clock.Now());
        }
    }
}
