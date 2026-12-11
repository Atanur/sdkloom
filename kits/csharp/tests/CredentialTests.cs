// @requirement SDKL-PIPE-001
// @requirement SDKL-PIPE-002
using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;

namespace Sdkloom.Runtime.Tests
{
    public static class CredentialTests
    {
        private static readonly KeyValuePair<string, Json>[] None = new KeyValuePair<string, Json>[0];

        private static readonly Middleware Bearer = (request, next, ctx) => next(request.WithHeader("authorization", "Bearer " + Js.ToStr(ctx.Config("token"))));

        private static readonly Middleware Tag = (request, next, ctx) => next(request.WithHeader("x-tag", "1"));

        private static OperationSpec Spec(IReadOnlyList<string>? skip = null) =>
            new OperationSpec("getThing", "GET", "/things", null, BodyKind.Json, new Dictionary<int, ErrorFactory>(), new string[0], skip: skip);

        private static (ClientRuntime Runtime, MockTransport Transport) Runtime(params MiddlewareEntry[] sdkWide)
        {
            var transport = new MockTransport();
            transport.Route("GET", "/things").ReplyJson(200, Json.Null).ReplyJson(200, Json.Null);
            return (new ClientRuntime("http://api.test", transport, new FakeClock(), sdkWide, new Dictionary<string, MiddlewareEntry>(), new MiddlewareEntry[0], new EventListener[0], null, new SdkInfo("things", "1.0.0", "csharp")), transport);
        }

        private static Task Send(ClientRuntime runtime, OperationSpec spec) => Call.Send(runtime, spec, new CallArgs(None, None, None, null), null, CancellationToken.None);

        private static MiddlewareEntry BearerWith(Credential credential) =>
            MiddlewareEntry.Of("bearer", Bearer, None, new[] { new KeyValuePair<string, Credential?>("token", credential) });

        public static async Task ATextCredentialReachesTheMiddlewareAsText()
        {
            var (runtime, transport) = Runtime(BearerWith("static"));

            await Send(runtime, Spec());

            Check.Equal("Bearer static", transport.Calls().Single().Header("authorization"));
        }

        public static async Task AProviderRunsBeforeEveryRequest()
        {
            var count = 0;
            var (runtime, transport) = Runtime(BearerWith(new Credential(token => Task.FromResult("v" + (++count)))));

            await Send(runtime, Spec());
            await Send(runtime, Spec());

            Check.Equal("Bearer v1,Bearer v2", string.Join(",", transport.Calls().Select(call => call.Header("authorization"))));
        }

        public static async Task AFailingProviderFailsTheCallNamingTheMiddlewareAndFieldButNeverTheValue()
        {
            var (runtime, transport) = Runtime(BearerWith(new Credential(token => throw new InvalidOperationException("vault down"))));

            var error = await Check.ThrowsAsync<SdkException>(() => Send(runtime, Spec()));

            Check.Equal("credential token of middleware bearer failed: vault down", error.Message);
            Check.Equal(0, transport.Calls().Count);
        }

        public static async Task AProviderThatReturnsNullFailsTheCall()
        {
            var (runtime, _) = Runtime(BearerWith(new Credential(token => Task.FromResult<string>(null!))));

            var error = await Check.ThrowsAsync<SdkException>(() => Send(runtime, Spec()));

            Check.Equal("credential token of middleware bearer failed: the provider returned null", error.Message);
        }

        public static async Task CancellingTheCallDuringAProviderStaysCancellation()
        {
            var (runtime, _) = Runtime(BearerWith(new Credential(token => Task.FromCanceled<string>(token))));
            using var cancel = new CancellationTokenSource();
            cancel.Cancel();

            await Check.ThrowsAsync<OperationCanceledException>(() => Call.Send(runtime, Spec(), new CallArgs(None, None, None, null), null, cancel.Token));
        }

        public static void ACredentialNeverShowsItsValue()
        {
            Check.Equal("[REDACTED]", new Credential("sk_live_secret").ToString());
            Check.True(new Credential("").IsEmpty && !new Credential("x").IsEmpty && !new Credential(token => Task.FromResult("")).IsEmpty, "IsEmpty is true only for an empty fixed value");
        }

        public static async Task SkipLeavesSdkWideMiddlewareOutOfAnOperationOnly()
        {
            var (runtime, transport) = Runtime(MiddlewareEntry.Of("tag", Tag, None), BearerWith("t"));

            await Send(runtime, Spec(new[] { "tag" }));
            await Send(runtime, Spec());

            var calls = transport.Calls();
            Check.Equal(null, calls[0].Header("x-tag"));
            Check.Equal("Bearer t", calls[0].Header("authorization"));
            Check.Equal("1", calls[1].Header("x-tag"));
        }

        public static async Task SkipDoesNotTouchUserMiddleware()
        {
            var transport = new MockTransport();
            transport.Route("GET", "/things").ReplyJson(200, Json.Null);
            var runtime = new ClientRuntime("http://api.test", transport, new FakeClock(), new[] { MiddlewareEntry.Of("tag", Tag, None) }, new Dictionary<string, MiddlewareEntry>(), new[] { MiddlewareEntry.Of("tag", Tag, None) }, new EventListener[0], null, new SdkInfo("things", "1.0.0", "csharp"));

            await Send(runtime, Spec(new[] { "tag" }));

            Check.Equal("1", transport.Calls().Single().Header("x-tag"));
        }

        public static void SetIfAbsentStoresOnceAndHonoursExpiry()
        {
            var clock = new FakeClock();
            var state = new State(clock);

            Check.True(state.SetIfAbsent("lease", "a", 1000), "first store");
            Check.True(!state.SetIfAbsent("lease", "b"), "held");
            Check.Equal("\"a\"", state.Get("lease").ToJsonString());
            clock.Advance(1000);
            Check.True(state.SetIfAbsent("lease", "c"), "expired is absent");
            Check.Equal("\"c\"", state.Get("lease").ToJsonString());
        }

        public static void DeleteIfRemovesOnlyTheExpectedText()
        {
            var state = new State(new FakeClock());
            state.Set("token", "a");
            state.Set("number", 1L);

            state.DeleteIf("token", "b");
            Check.Equal("\"a\"", state.Get("token").ToJsonString());
            state.DeleteIf("number", "1");
            Check.Equal("1", state.Get("number").ToJsonString());
            state.DeleteIf("token", "a");
            Check.True(state.Get("token").IsNull, "removed");
            state.DeleteIf("missing", "a");
        }

        public static void ConcurrentSetIfAbsentHasExactlyOneWinner()
        {
            var state = new State(new FakeClock());
            var wins = 0;

            Parallel.For(0, 64, index =>
            {
                if (state.SetIfAbsent("lease", index))
                {
                    Interlocked.Increment(ref wins);
                }
            });

            Check.Equal(1, wins);
        }
    }
}
