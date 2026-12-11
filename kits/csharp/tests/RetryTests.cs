// @requirement SDKL-RETRY-001
// @requirement SDKL-RETRY-002
// @requirement SDKL-RETRY-003
// @requirement SDKL-ERR-004
// @requirement SDKL-CALL-001
// @requirement SDKL-LIFE-002
using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;

namespace Sdkloom.Runtime.Tests
{
    public static class RetryTests
    {
        private static readonly KeyValuePair<string, Json>[] None = new KeyValuePair<string, Json>[0];

        private static OperationSpec Spec(string method) =>
            new OperationSpec("op", method, "/things", null, BodyKind.Json, new Dictionary<int, ErrorFactory>(), new string[0]);

        private static ClientRuntime Runtime(ITransport transport, IClock clock, RetryPolicy? retry = null, IReadOnlyList<MiddlewareEntry>? user = null, IReadOnlyList<EventListener>? listeners = null) =>
            new ClientRuntime("http://api.test", transport, clock, new MiddlewareEntry[0], new Dictionary<string, MiddlewareEntry>(), user ?? new MiddlewareEntry[0], listeners ?? new EventListener[0], null, new SdkInfo("t", "1", "csharp"), retry: retry);

        private static Task<HttpResponse> Send(ClientRuntime runtime, string method = "GET", CallOptions? options = null, CancellationToken cancellationToken = default) =>
            Call.Send(runtime, Spec(method), new CallArgs(None, None, None, null), options, cancellationToken);

        private static RetryPolicy Policy(int maxRetries, bool jitter = false) => new RetryPolicy { MaxRetries = maxRetries, InitialDelayMs = 100, Jitter = jitter };

        public static void ThePolicyDefaultsAreOffAndTheDocumentedOnes()
        {
            var policy = new RetryPolicy();

            Check.Equal(0, policy.MaxRetries);
            Check.Equal(500L, policy.InitialDelayMs);
            Check.Equal(30000L, policy.MaxDelayMs);
            Check.Equal(true, policy.Jitter);
            Check.Equal(false, policy.RetryNonIdempotent);
            Check.Equal("Idempotency-Key", policy.IdempotencyHeader);
            Check.Equal(false, policy.AutoIdempotencyKey);
        }

        public static void RetryableFlagsFollowTheSpec()
        {
            Check.Equal(true, new TransportException("network", null).Retryable);
            Check.Equal(true, new TransportException("timeout", null).Retryable);
            Check.Equal(false, new TransportException("other", null).Retryable);
            foreach (var status in new[] { 408, 429, 500, 503, 599 })
            {
                Check.Equal(true, new ApiException("ApiError", status, Json.Null, ScriptedTransport.Reply(status)).Retryable, "status " + status);
            }

            Check.Equal(false, new ApiException("ApiError", 404, Json.Null, ScriptedTransport.Reply(404)).Retryable);
        }

        public static async Task AGetIsRetriedWithBackoffWaitedOnTheClock()
        {
            var clock = new FakeClock();
            var transport = new ScriptedTransport((request, number) => ScriptedTransport.Reply(number < 3 ? 503 : 200));

            var response = await Send(Runtime(transport, clock, Policy(3)));

            Check.Equal(200, response.Status);
            Check.Equal(3, transport.Calls.Count);
            Check.Equal(300L, clock.Now(), "100 + 200 ms of backoff");
        }

        public static async Task TheBackoffIsCappedAndJitterShortensIt()
        {
            var capped = new FakeClock();
            var cappedTransport = new ScriptedTransport((request, number) => ScriptedTransport.Reply(number < 4 ? 500 : 200));
            var policy = new RetryPolicy { MaxRetries = 3, InitialDelayMs = 100, MaxDelayMs = 150, Jitter = false };
            await Send(Runtime(cappedTransport, capped, policy));
            Check.Equal(400L, capped.Now(), "100 + 150 + 150");

            var jittered = new FakeClock();
            var jitteredTransport = new ScriptedTransport((request, number) => ScriptedTransport.Reply(number < 2 ? 500 : 200));
            await Send(Runtime(jitteredTransport, jittered, Policy(1, true)));
            Check.True(jittered.Now() >= 50 && jittered.Now() < 100, "jittered delay " + jittered.Now());
        }

        public static async Task ItGivesUpAfterMaxRetriesAndThrowsTheLastError()
        {
            var transport = new ScriptedTransport((request, number) => ScriptedTransport.Reply(503));

            var error = await Check.ThrowsAsync<ApiException>(() => Send(Runtime(transport, new FakeClock(), Policy(2))));

            Check.Equal(503, error.Status);
            Check.Equal(3, transport.Calls.Count);
        }

        public static async Task RetriesAreOffByDefault()
        {
            var transport = new ScriptedTransport((request, number) => ScriptedTransport.Reply(503));

            await Check.ThrowsAsync<ApiException>(() => Send(Runtime(transport, new FakeClock())));

            Check.Equal(1, transport.Calls.Count);
        }

        public static async Task A408IsRetriedButAClientErrorIsNot()
        {
            var timedOut = new ScriptedTransport((request, number) => ScriptedTransport.Reply(number < 2 ? 408 : 200));
            var missing = new ScriptedTransport((request, number) => ScriptedTransport.Reply(404));

            var response = await Send(Runtime(timedOut, new FakeClock(), Policy(2)));
            await Check.ThrowsAsync<ApiException>(() => Send(Runtime(missing, new FakeClock(), Policy(2))));

            Check.Equal(200, response.Status);
            Check.Equal(2, timedOut.Calls.Count);
            Check.Equal(1, missing.Calls.Count);
        }

        public static async Task RetryAfterInSecondsReplacesTheBackoffAndIsCapped()
        {
            var clock = new FakeClock();
            var transport = new ScriptedTransport((request, number) => number < 2 ? ScriptedTransport.Reply(429, "retry-after", "2") : ScriptedTransport.Reply(200));
            await Send(Runtime(transport, clock, Policy(1, true)));
            Check.Equal(2000L, clock.Now(), "2 seconds, without jitter");

            var capped = new FakeClock();
            var cappedTransport = new ScriptedTransport((request, number) => number < 2 ? ScriptedTransport.Reply(503, "Retry-After", "120") : ScriptedTransport.Reply(200));
            var policy = new RetryPolicy { MaxRetries = 1, InitialDelayMs = 100, MaxDelayMs = 5000 };
            await Send(Runtime(cappedTransport, capped, policy));
            Check.Equal(5000L, capped.Now(), "capped at MaxDelayMs");
        }

        public static async Task RetryAfterAsAnHttpDateIsComparedWithTheClientClock()
        {
            var date = new DateTimeOffset(2015, 10, 21, 7, 28, 0, TimeSpan.Zero);
            var clock = new FakeClock { UtcStart = date.AddSeconds(-3) };
            var transport = new ScriptedTransport((request, number) => number < 2 ? ScriptedTransport.Reply(503, "retry-after", "Wed, 21 Oct 2015 07:28:00 GMT") : ScriptedTransport.Reply(200));
            await Send(Runtime(transport, clock, Policy(1)));
            Check.Equal(3000L, clock.Now(), "three seconds until the date");

            var past = new FakeClock { UtcStart = date.AddHours(1) };
            var pastTransport = new ScriptedTransport((request, number) => number < 2 ? ScriptedTransport.Reply(503, "retry-after", "Wed, 21 Oct 2015 07:28:00 GMT") : ScriptedTransport.Reply(200));
            await Send(Runtime(pastTransport, past, Policy(1)));
            Check.Equal(0L, past.Now(), "a date in the past waits 0");
        }

        public static void RetryAfterThatCannotBeReadIsIgnored()
        {
            var clock = new FakeClock();

            Check.Equal(null, Retries.RetryAfterMs("soon", clock, 30000));
            Check.Equal(null, Retries.RetryAfterMs("", clock, 30000));
            Check.Equal(null, Retries.RetryAfterMs(null, clock, 30000));
            Check.Equal(null, Retries.RetryAfterMs("-5", clock, 30000));
            Check.Equal(null, Retries.RetryAfterMs(" 1.5 ", clock, 30000));
            Check.Equal(0L, Retries.RetryAfterMs("0", clock, 30000));
            Check.Equal(30000L, Retries.RetryAfterMs("99999999999999999999", clock, 30000));
        }

        public static async Task APostWithoutAnIdempotencyKeyIsNotRetried()
        {
            var transport = new ScriptedTransport((request, number) => ScriptedTransport.Reply(503));

            await Check.ThrowsAsync<ApiException>(() => Send(Runtime(transport, new FakeClock(), Policy(3)), "POST"));

            Check.Equal(1, transport.Calls.Count);
        }

        public static async Task APostWithTheCallsIdempotencyKeyIsRetriedWithTheSameKey()
        {
            var transport = new ScriptedTransport((request, number) => ScriptedTransport.Reply(number < 3 ? 503 : 200));

            var response = await Send(Runtime(transport, new FakeClock(), Policy(3)), "POST", new CallOptions { IdempotencyKey = "k-1" });

            Check.Equal(200, response.Status);
            Check.Equal(3, transport.Calls.Count);
            Check.True(transport.Calls.All(call => call.Header("idempotency-key") == "k-1"), "every attempt carries the key");
        }

        public static async Task ARetryNonIdempotentPolicyRepeatsAPatchWithoutAKey()
        {
            var transport = new ScriptedTransport((request, number) => ScriptedTransport.Reply(number < 2 ? 503 : 200));
            var policy = new RetryPolicy { MaxRetries = 1, InitialDelayMs = 1, Jitter = false, RetryNonIdempotent = true };

            await Send(Runtime(transport, new FakeClock(), policy), "PATCH");

            Check.Equal(2, transport.Calls.Count);
            Check.Equal(null, transport.Calls[0].Header("idempotency-key"));
        }

        public static async Task AutoIdempotencyKeyIsOneUuidForEveryAttemptAndMakesAPostRepeatable()
        {
            var transport = new ScriptedTransport((request, number) => ScriptedTransport.Reply(number < 3 ? 503 : 200));
            var policy = new RetryPolicy { MaxRetries = 3, InitialDelayMs = 1, Jitter = false, AutoIdempotencyKey = true };
            var runtime = Runtime(transport, new FakeClock(), policy);

            await Send(runtime, "POST");
            await Send(runtime, "POST");

            var keys = transport.Calls.Select(call => call.Header("idempotency-key")).ToList();
            Check.Equal(4, keys.Count, "three attempts, then one more call");
            Check.True(keys.Take(3).All(key => key != null && key == keys[0]), "the same key on every attempt");
            Check.True(Guid.TryParse(keys[0], out _), "a UUID");
            Check.True(keys[3] != keys[0], "a new key for a new call");
        }

        public static async Task AnExistingIdempotencyHeaderIsKeptByAutoIdempotencyKey()
        {
            var transport = new ScriptedTransport((request, number) => ScriptedTransport.Reply(200));
            var policy = new RetryPolicy { AutoIdempotencyKey = true };

            await Send(Runtime(transport, new FakeClock(), policy), "POST", new CallOptions { Headers = new[] { new KeyValuePair<string, string>("Idempotency-Key", "mine") } });

            Check.Equal("mine", transport.Calls.Single().Header("idempotency-key"));
        }

        public static async Task TransportErrorsOfNetworkAndTimeoutAreRetried()
        {
            var transport = new ScriptedTransport((request, number) =>
                number == 1 ? throw new TransportException("network", null) : number == 2 ? throw new TransportException("timeout", null) : ScriptedTransport.Reply(200));

            var response = await Send(Runtime(transport, new FakeClock(), Policy(2)));

            Check.Equal(200, response.Status);
            Check.Equal(3, transport.Calls.Count);
        }

        public static async Task ATransportErrorIsThrownOnceTheRetriesAreSpent()
        {
            var transport = new ScriptedTransport((request, number) => throw new TransportException("network", null));

            var error = await Check.ThrowsAsync<TransportException>(() => Send(Runtime(transport, new FakeClock(), Policy(1))));

            Check.Equal("network", error.Reason);
            Check.Equal(2, transport.Calls.Count);
        }

        public static async Task ACancellationIsNeverRetried()
        {
            var transport = new ScriptedTransport((request, number) => throw new OperationCanceledException());

            await Check.ThrowsAsync<OperationCanceledException>(() => Send(Runtime(transport, new FakeClock(), Policy(3))));

            Check.Equal(1, transport.Calls.Count);
        }

        public static async Task ACancelledCallStopsWaitingBetweenAttempts()
        {
            using var source = new CancellationTokenSource();
            var transport = new ScriptedTransport((request, number) =>
            {
                source.Cancel();
                return ScriptedTransport.Reply(503);
            });

            await Check.ThrowsAsync<OperationCanceledException>(() => Send(Runtime(transport, new FakeClock(), Policy(3)), "GET", null, source.Token));

            Check.Equal(1, transport.Calls.Count);
        }

        public static async Task TheCallsPolicyReplacesTheClientsAndMiddlewareRunsOnce()
        {
            var runs = 0;
            var counting = MiddlewareEntry.Of("count", (request, next, ctx) =>
            {
                runs++;
                return next(request);
            }, new KeyValuePair<string, Json>[0]);
            var transport = new ScriptedTransport((request, number) => ScriptedTransport.Reply(number < 3 ? 503 : 200));

            var response = await Send(Runtime(transport, new FakeClock(), null, new[] { counting }), "GET", new CallOptions { Retry = Policy(2) });

            Check.Equal(200, response.Status);
            Check.Equal(3, transport.Calls.Count);
            Check.Equal(1, runs, "the middleware chain is not repeated");
        }

        public static async Task EachRetryIsOneRequestRetryEventAndTheEndReportsTheAttempts()
        {
            var names = new List<string>();
            var transport = new ScriptedTransport((request, number) => ScriptedTransport.Reply(number < 3 ? 503 : 200));
            var listeners = new EventListener[] { (name, fields) => names.Add(name) };

            await Send(Runtime(transport, new FakeClock(), Policy(3), null, listeners));

            Check.Equal(2, names.Count(name => name == Observe.RequestRetry));
            Check.Equal(1, names.Count(name => name == Observe.RequestEnd));
        }

        public static async Task MiddlewareSeesTheCallsTimeoutAndCancellationToken()
        {
            long? seen = null;
            var token = CancellationToken.None;
            using var source = new CancellationTokenSource();
            var spy = MiddlewareEntry.Of("spy", (request, next, ctx) =>
            {
                seen = ctx.TimeoutMs;
                token = ctx.CancellationToken;
                return next(request);
            }, new KeyValuePair<string, Json>[0]);
            var transport = new ScriptedTransport((request, number) => ScriptedTransport.Reply(200));

            await Send(Runtime(transport, new FakeClock(), null, new[] { spy }), "GET", new CallOptions { TimeoutMs = 1234 }, source.Token);

            Check.Equal(1234L, seen ?? -1L);
            Check.True(token == source.Token, "the call's cancellation token");
        }
    }
}
