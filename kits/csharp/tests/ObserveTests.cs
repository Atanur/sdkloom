// @requirement SDKL-OBS-001
// @requirement SDKL-OBS-002
// @requirement SDKL-OBS-003
// @requirement SDKL-ERR-002
using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;

namespace Sdkloom.Runtime.Tests
{
    public static class ObserveTests
    {
        private const string TraceId = "0af7651916cd43dd8448eb211c80319c";
        private const string SpanId = "b7ad6b7169203331";

        private static readonly OperationSpec GetOrder = new OperationSpec("getOrder", "GET", "/orders/{id}", null, BodyKind.Json, new Dictionary<int, ErrorFactory>(), new string[0]);

        private sealed class Script : ITransport
        {
            private readonly Func<HttpRequest, Task<HttpResponse>> _send;

            public Script(Func<HttpRequest, Task<HttpResponse>> send)
            {
                _send = send;
            }

            public Task<HttpResponse> Send(HttpRequest request, SendOptions options) => _send(request);
        }

        private sealed class Seen
        {
            public List<string> Names { get; } = new List<string>();

            public List<Json> Fields { get; } = new List<Json>();

            public void Record(string name, Json fields)
            {
                Names.Add(name);
                Fields.Add(fields);
            }

            public List<Json> Named(string name) => Names.Select((item, index) => (item, index)).Where(pair => pair.item == name).Select(pair => Fields[pair.index]).ToList();
        }

        private static HttpResponse Respond(int status, params string[] headers) =>
            new HttpResponse(status, Enumerable.Range(0, headers.Length / 2).Select(index => new KeyValuePair<string, string>(headers[index * 2], headers[(index * 2) + 1])).ToList(), System.Text.Encoding.UTF8.GetBytes("{}"));

        private static ClientRuntime Runtime(Func<HttpRequest, Task<HttpResponse>> send, Seen seen, IClock? clock = null, ITracer? tracer = null, params MiddlewareEntry[] middleware) =>
            new ClientRuntime("https://api.test/v1", new Script(send), clock ?? new FakeClock(), middleware, new Dictionary<string, MiddlewareEntry>(), new MiddlewareEntry[0], new EventListener[] { seen.Record }, null, new SdkInfo("t", "1", "csharp"), null, null, tracer);

        private static Task<HttpResponse> Run(ClientRuntime runtime, CallOptions? options = null) =>
            Call.Send(
                runtime,
                GetOrder,
                new CallArgs(new[] { new KeyValuePair<string, Json>("id", "o1") }, new[] { new KeyValuePair<string, Json>("key", "secret") }, new KeyValuePair<string, Json>[0], null),
                options,
                CancellationToken.None);

        public static async Task ASuccessfulCallReportsStartAndEndWithRequestIdAndDuration()
        {
            var clock = new FakeClock(100);
            var seen = new Seen();

            await Run(Runtime(request =>
            {
                clock.Advance(42);
                return Task.FromResult(Respond(200, "X-Amzn-RequestId", "amz-1"));
            }, seen, clock));

            const string Base = "\"operation\":\"getOrder\",\"method\":\"GET\",\"path\":\"/orders/{id}\",\"url\":\"https://api.test/v1/orders/o1\"";
            Check.Equal("request.start,request.end", string.Join(",", seen.Names));
            Check.Equal("{" + Base + ",\"attempt\":1}", seen.Fields[0].ToJsonString());
            Check.Equal("{" + Base + ",\"attempt\":1,\"status\":200,\"requestId\":\"amz-1\",\"durationMs\":42}", seen.Fields[1].ToJsonString());
        }

        public static async Task ANon2xxResponseReportsRequestError()
        {
            var seen = new Seen();

            var error = await Check.ThrowsAsync<ApiException>(() => Run(Runtime(request => Task.FromResult(Respond(503, "request-id", "r-9")), seen)));

            Check.Equal("ApiError: HTTP 503 (request id r-9)", error.Message);
            Check.Equal("request.start,request.error", string.Join(",", seen.Names));
            var failed = seen.Named("request.error")[0];
            Check.Equal(503L, Js.ToLong(failed.Get("status")!));
            Check.Equal("r-9", Js.Str(failed.Get("requestId")!));
            Check.Equal("ApiError: HTTP 503 (request id r-9)", Js.Str(failed.Get("error")!));
        }

        public static async Task ATransportFailureReportsRequestErrorWithoutAStatus()
        {
            var seen = new Seen();

            await Check.ThrowsAsync<TransportException>(() => Run(Runtime(request => throw new TransportException("network", null), seen)));

            var failed = seen.Named("request.error")[0];
            Check.True(failed.Get("status") == null, "no status");
            Check.Equal("TransportError: request failed: network", Js.Str(failed.Get("error")!));
        }

        public static async Task EveryFurtherAttemptReportsRequestRetryAndCtxSendIsNoAttempt()
        {
            var seen = new Seen();
            var calls = 0;
            Func<HttpRequest, Task<HttpResponse>> transport = request =>
            {
                if (request.Header("x-token") != null)
                {
                    return Task.FromResult(Respond(200));
                }

                calls++;
                if (calls == 1)
                {
                    throw new TransportException("network", null);
                }

                return Task.FromResult(Respond(calls == 2 ? 500 : 200));
            };
            Middleware retry = async (request, next, ctx) =>
            {
                await ctx.Send(request.WithHeader("x-token", "1")).ConfigureAwait(false);
                for (var attempt = 0; attempt < 3; attempt++)
                {
                    try
                    {
                        var response = await next(request).ConfigureAwait(false);
                        if (response.Status < 500)
                        {
                            return response;
                        }
                    }
                    catch (TransportException)
                    {
                    }
                }

                throw new SdkException("gave up");
            };

            await Run(Runtime(transport, seen, null, null, MiddlewareEntry.Of("retry", retry, new KeyValuePair<string, Json>[0])));

            var retries = seen.Named("request.retry");
            Check.Equal(2, retries.Count);
            Check.Equal(2L, Js.ToLong(retries[0].Get("attempt")!));
            Check.Equal("TransportError: request failed: network", Js.Str(retries[0].Get("error")!));
            Check.Equal(3L, Js.ToLong(retries[1].Get("attempt")!));
            Check.Equal(500L, Js.ToLong(retries[1].Get("status")!));
            Check.Equal(3L, Js.ToLong(seen.Named("request.end")[0].Get("attempt")!));
        }

        public static async Task AListenerThatThrowsNeverBreaksTheCall()
        {
            var names = new List<string>();
            EventListener broken = (name, fields) => throw new InvalidOperationException("boom");
            EventListener good = (name, fields) => names.Add(name);
            var runtime = new ClientRuntime("https://api.test/v1", new Script(request => Task.FromResult(Respond(200))), new FakeClock(), new MiddlewareEntry[0], new Dictionary<string, MiddlewareEntry>(), new MiddlewareEntry[0], new[] { broken, good }, null, new SdkInfo("t", "1", "csharp"));

            await Run(runtime);

            Check.Equal("request.start,sdkloom.listener_error,request.end,sdkloom.listener_error", string.Join(",", names));
        }

        private sealed class RecordingTracer : ITracer
        {
            public RecordingTracer(string? traceparent = null, bool failStart = false, bool failEnd = false, bool failTraceparent = false)
            {
                Traceparent = traceparent;
                FailStart = failStart;
                FailEnd = failEnd;
                FailTraceparent = failTraceparent;
            }

            public string? Traceparent { get; }

            public bool FailStart { get; }

            public bool FailEnd { get; }

            public bool FailTraceparent { get; }

            public List<string> Started { get; } = new List<string>();

            public List<IReadOnlyDictionary<string, string>> Attributes { get; } = new List<IReadOnlyDictionary<string, string>>();

            public List<SpanResult> Ended { get; } = new List<SpanResult>();

            public ISpan StartSpan(string name, IReadOnlyDictionary<string, string> attributes)
            {
                if (FailStart)
                {
                    throw new InvalidOperationException("no collector");
                }

                Started.Add(name);
                Attributes.Add(attributes);
                return new RecordingSpan(this);
            }
        }

        private sealed class RecordingSpan : ISpan
        {
            private readonly RecordingTracer _tracer;

            public RecordingSpan(RecordingTracer tracer)
            {
                _tracer = tracer;
            }

            public string? Traceparent => _tracer.FailTraceparent ? throw new InvalidOperationException("no traceparent") : _tracer.Traceparent;

            public void End(SpanResult result)
            {
                if (_tracer.FailEnd)
                {
                    throw new InvalidOperationException("end failed");
                }

                _tracer.Ended.Add(result);
            }
        }

        public static async Task TheSpanTraceparentIsSentAndTheSpanEndsWithTheResult()
        {
            var sent = new List<string?>();
            var tracer = new RecordingTracer(Observe.FormatTraceparent(TraceId, SpanId));

            await Run(Runtime(request =>
            {
                sent.Add(request.Header("traceparent"));
                return Task.FromResult(Respond(200));
            }, new Seen(), null, tracer));

            Check.Equal("00-" + TraceId + "-" + SpanId + "-01", sent.Single());
            Check.Equal("GET /orders/{id}", tracer.Started.Single());
            Check.Equal("https://api.test/v1/orders/o1", tracer.Attributes[0]["url.full"]);
            Check.Equal("getOrder", tracer.Attributes[0]["sdkloom.operation"]);
            var result = tracer.Ended.Single();
            Check.Equal(200, result.Status!.Value);
            Check.Equal(1, result.Attempts);
            Check.True(result.Error == null && result.RequestId == null, "no error, no request id");
        }

        public static async Task AFailedCallEndsTheSpanWithTheError()
        {
            var tracer = new RecordingTracer();

            await Check.ThrowsAsync<ApiException>(() => Run(Runtime(request => Task.FromResult(Respond(404, "x-request-id", "r1")), new Seen(), null, tracer)));

            var result = tracer.Ended.Single();
            Check.Equal(404, result.Status!.Value);
            Check.Equal("r1", result.RequestId);
            Check.Equal("ApiError: HTTP 404 (request id r1)", result.Error);
        }

        public static async Task ATraceparentTheCallerSetIsKeptAndATracerThatThrowsNeverBreaksTheCall()
        {
            var sent = new List<string?>();
            Func<HttpRequest, Task<HttpResponse>> transport = request =>
            {
                sent.Add(request.Header("traceparent"));
                return Task.FromResult(Respond(200));
            };
            const string Mine = "00-11111111111111111111111111111111-2222222222222222-00";

            await Run(Runtime(transport, new Seen(), null, new RecordingTracer(Observe.NewTraceparent())), new CallOptions { Headers = new[] { new KeyValuePair<string, string>("traceparent", Mine) } });
            Check.Equal(Mine, sent.Single());

            var seen = new Seen();
            await Run(Runtime(transport, seen, null, new RecordingTracer(failStart: true)));
            await Run(Runtime(transport, seen, null, new RecordingTracer(failEnd: true)));
            await Run(Runtime(transport, seen, null, new RecordingTracer(failTraceparent: true)));
            var reported = seen.Named("sdkloom.listener_error").Select(fields => Js.Str(fields.Get("event")!) + ": " + Js.Str(fields.Get("error")!)).ToList();
            Check.Equal("tracer.startSpan: no collector,tracer.end: end failed,tracer.traceparent: no traceparent", string.Join(",", reported));
        }

        public static void TraceparentIsFormattedAndParsedTheW3cWay()
        {
            Check.Equal("00-" + TraceId + "-" + SpanId + "-00", Observe.FormatTraceparent(TraceId, SpanId, false));
            var parsed = Observe.ParseTraceparent("00-" + TraceId + "-" + SpanId + "-01")!;
            Check.Equal(TraceId, parsed.TraceId);
            Check.Equal(SpanId, parsed.SpanId);
            Check.True(parsed.Sampled, "sampled");
            Check.True(!Observe.ParseTraceparent("00-" + TraceId + "-" + SpanId + "-00")!.Sampled, "not sampled");
            Check.True(Observe.ParseTraceparent("01-" + TraceId + "-" + SpanId + "-01-extra") != null, "a newer version may append fields");
            var bad = new[]
            {
                string.Empty,
                "garbage",
                "ff-" + TraceId + "-" + SpanId + "-01",
                "00-" + TraceId + "-" + SpanId + "-01-extra",
                "00-" + new string('0', 32) + "-" + SpanId + "-01",
                "00-" + TraceId + "-" + new string('0', 16) + "-01",
                "00-" + TraceId.ToUpperInvariant() + "-" + SpanId + "-01",
                "00-" + TraceId.Substring(2) + "-" + SpanId + "-01",
                "00-" + TraceId + "-" + SpanId + "-1",
            };
            foreach (var value in bad)
            {
                Check.True(Observe.ParseTraceparent(value) == null, "accepted " + value);
            }

            Check.True(Check.Throws<SdkArgumentException>(() => Observe.FormatTraceparent("zz", SpanId)).Message.Contains("trace id"), "trace id");
            Check.True(Check.Throws<SdkArgumentException>(() => Observe.FormatTraceparent(TraceId, new string('0', 16))).Message.Contains("span id"), "span id");
            Check.Equal(32, Observe.NewTraceId().Length);
            Check.Equal(16, Observe.NewSpanId().Length);
            Check.True(Observe.NewTraceId() != Observe.NewTraceId(), "random");
            Check.True(Observe.ParseTraceparent(Observe.NewTraceparent()) != null, "a new traceparent parses");
        }

        public static void UrlsLoseTheirQueryAndFragmentAndLogListenerMapsLevels()
        {
            Check.Equal("https://a.test/x", Observe.SafeUrl("https://a.test/x?key=secret#top"));
            Check.Equal("https://a.test/x", Observe.SafeUrl("https://a.test/x#top?x"));
            Check.Equal("https://a.test/x", Observe.SafeUrl("https://a.test/x"));
            var lines = new List<string>();
            var listener = Observe.LogListener((level, name, fields) => lines.Add(level + " " + name));
            foreach (var name in new[] { "request.start", "request.retry", "request.error", "request.end" })
            {
                listener(name, Json.Null);
            }

            Check.Equal("info request.start,warn request.retry,error request.error,info request.end", string.Join(",", lines));
        }

        public static void TheRequestIdIsTheFirstOfTheThreeHeadersInAnyLetterCase()
        {
            Check.Equal("a", Observe.RequestIdOf(Respond(500, "X-Amzn-RequestId", "c", "Request-Id", "b", "X-Request-ID", "a")));
            Check.Equal("b", Observe.RequestIdOf(Respond(500, "X-Amzn-RequestId", "c", "Request-Id", "b")));
            Check.Equal("c", Observe.RequestIdOf(Respond(500, "x-amzn-requestid", "c")));
            Check.Equal("b", Observe.RequestIdOf(Respond(500, "x-request-id", string.Empty, "request-id", "b")));
            Check.Equal(null, Observe.RequestIdOf(Respond(500)));
            Check.Equal("ApiError: HTTP 500", new ApiException("ApiError", 500, Json.Null, Respond(500)).Message);
            Check.Equal("NotFound: HTTP 404 (request id r1)", new ApiException("NotFound", 404, Json.Null, Respond(404, "x-request-id", "r1")).Message);
        }

        public static async Task EveryListenerHearsEveryEventInOrder()
        {
            var first = new List<string>();
            var second = new List<string>();
            var runtime = new ClientRuntime("https://api.test/v1", new Script(request => Task.FromResult(Respond(200))), new FakeClock(), new MiddlewareEntry[0], new Dictionary<string, MiddlewareEntry>(), new MiddlewareEntry[0], new EventListener[] { (name, fields) => first.Add(name), (name, fields) => second.Add(name) }, null, new SdkInfo("t", "1", "csharp"));

            await Run(runtime);

            Check.Equal("request.start,request.end", string.Join(",", first));
            Check.Equal(string.Join(",", first), string.Join(",", second));
        }

        public static void CombineMakesEveryHandlerOfAMulticastDelegateAListenerOfItsOwn()
        {
            var names = new List<string>();
            EventListener first = (name, fields) => throw new InvalidOperationException("boom");
            EventListener second = (name, fields) => names.Add("second " + name);
            EventListener third = (name, fields) => names.Add("third " + name);
            var combined = Events.Combine(first + second, new[] { third });

            Check.Equal(3, combined.Count);
            Events.Emit(combined, "x", Json.Null);
            Check.Equal("second x,third x,second sdkloom.listener_error,third sdkloom.listener_error", string.Join(",", names));
            Check.Equal(0, Events.Combine(null, null).Count);
        }
    }
}
