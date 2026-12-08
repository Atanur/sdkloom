// @requirement SDKL-VERSION-001
// @requirement SDKL-HTTP-007
// @requirement SDKL-HTTP-008
// @requirement SDKL-HTTP-010
using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;

namespace Sdkloom.Runtime.Tests
{
    public sealed class NotFoundException : ApiException
    {
        public NotFoundException(int status, Json body, HttpResponse response)
            : base("NotFound", status, body, response)
        {
        }
    }

    public static class ClientTests
    {
        private static readonly KeyValuePair<string, Json>[] None = new KeyValuePair<string, Json>[0];

        private static OperationSpec Spec(params string[] uses) =>
            new OperationSpec("getThing", "GET", "/things/{id}", null, BodyKind.Json, new Dictionary<int, ErrorFactory> { [404] = (status, body, response) => new NotFoundException(status, body, response) }, uses);

        private static ClientRuntime Runtime(MockTransport transport, IReadOnlyDictionary<string, MiddlewareEntry>? registry = null, IReadOnlyList<EventListener>? listeners = null) =>
            new ClientRuntime("http://api.test", transport, new FakeClock(), new MiddlewareEntry[0], registry ?? new Dictionary<string, MiddlewareEntry>(), new MiddlewareEntry[0], listeners ?? new EventListener[0], null, new SdkInfo("things", "1.0.0", "csharp"));

        private static CallArgs Args() => new CallArgs(new[] { new KeyValuePair<string, Json>("id", "a 1") }, None, new[] { new KeyValuePair<string, Json>("x-trace", Json.Null) }, null);

        public static async Task SendsTheRequestAndReturnsA2xxResponse()
        {
            var transport = new MockTransport();
            transport.Route("GET", "/things/{id}").ReplyJson(200, Json.Object(("id", "a 1")));

            var response = await Call.Send(Runtime(transport), Spec(), Args(), new CallOptions { Headers = new[] { new KeyValuePair<string, string>("x-extra", "1") } }, CancellationToken.None);

            var sent = transport.Calls().Single();
            Check.Equal("http://api.test/things/a%201", sent.Url);
            Check.Equal("application/json", sent.Header("accept"));
            Check.Equal("1", sent.Header("x-extra"));
            Check.Equal(null, sent.Header("x-trace"));
            Check.Equal("{\"id\":\"a 1\"}", response.Json().ToJsonString());
        }

        public static async Task ANon2xxResponseBecomesTheDeclaredErrorOrApiException()
        {
            var transport = new MockTransport();
            var route = transport.Route("GET", "/things/{id}");
            route.ReplyJson(404, Json.Object(("message", "gone"))).Reply(503, System.Text.Encoding.UTF8.GetBytes("down"), new[] { new KeyValuePair<string, string>("x-request-id", "r1") });

            var declared = await Check.ThrowsAsync<NotFoundException>(() => Call.Send(Runtime(transport), Spec(), Args(), null, CancellationToken.None));
            var other = await Check.ThrowsAsync<ApiException>(() => Call.Send(Runtime(transport), Spec(), Args(), null, CancellationToken.None));

            Check.Equal("NotFound: HTTP 404", declared.Message);
            Check.Equal("{\"message\":\"gone\"}", declared.Body.ToJsonString());
            Check.Equal(false, declared.Retryable);
            Check.Equal("ApiError", other.Name);
            Check.Equal("\"down\"", other.Body.ToJsonString());
            Check.Equal("r1", other.RequestId);
            Check.Equal("ApiError: HTTP 503 (request id r1)", other.Message);
            Check.Equal(true, other.Retryable);
        }

        public static async Task MiddlewareRunsInOrderWithItsConfigAndCanRetry()
        {
            var transport = new MockTransport();
            transport.Route("GET", "/things/{id}").Reply(500).ReplyJson(200, Json.Null);
            var events = new List<string>();
            Middleware retry = async (request, next, ctx) =>
            {
                var response = await next(request).ConfigureAwait(false);
                for (var attempt = 1; attempt <= Js.ToLong(ctx.Config("max")) && response.Status >= 500; attempt++)
                {
                    await ctx.Sleep(100).ConfigureAwait(false);
                    ctx.Emit("retry", Json.Object(("attempt", attempt)));
                    response = await next(request).ConfigureAwait(false);
                }

                return response;
            };
            var registry = new Dictionary<string, MiddlewareEntry> { ["retry"] = MiddlewareEntry.Of("retry", retry, new[] { new KeyValuePair<string, Json>("max", 2L) }) };
            var runtime = Runtime(transport, registry, new EventListener[] { (name, fields) => events.Add(name + fields.ToJsonString()) });

            var response = await Call.Send(runtime, Spec("retry"), Args(), null, CancellationToken.None);

            Check.Equal(200, response.Status);
            Check.Equal(
                "request.start{\"operation\":\"getThing\",\"method\":\"GET\",\"path\":\"/things/{id}\",\"url\":\"http://api.test/things/a%201\",\"attempt\":1};retry{\"attempt\":1};request.retry{\"operation\":\"getThing\",\"method\":\"GET\",\"path\":\"/things/{id}\",\"url\":\"http://api.test/things/a%201\",\"attempt\":2,\"status\":500};request.end{\"operation\":\"getThing\",\"method\":\"GET\",\"path\":\"/things/{id}\",\"url\":\"http://api.test/things/a%201\",\"attempt\":2,\"status\":200,\"durationMs\":100}",
                string.Join(";", events));
            Check.Equal(100L, runtime.Clock.Now());
        }

        public static void AListenerThatThrowsIsReportedNotPropagated()
        {
            var seen = new List<string>();
            EventListener broken = (name, fields) => throw new InvalidOperationException("boom");
            EventListener good = (name, fields) => seen.Add(name + fields.ToJsonString());

            Events.Emit(new[] { broken, good }, "x", Json.Object());

            Check.Equal("x{};sdkloom.listener_error{\"event\":\"x\",\"error\":\"boom\"}", string.Join(";", seen));
        }

        public static void StateExpiresOnTheClock()
        {
            var clock = new FakeClock();
            var state = new State(clock);
            state.Set("token", "t", 1000);

            Check.Equal("\"t\"", state.Get("token").ToJsonString());
            clock.Advance(1000);
            Check.True(state.Get("token").IsNull, "expired");
        }

        public static async Task AnUnknownMiddlewareFailsTheCall()
        {
            var error = await Check.ThrowsAsync<SdkException>(() => Call.Send(Runtime(new MockTransport()), Spec("missing"), Args(), null, CancellationToken.None));

            Check.Equal("unknown middleware missing", error.Message);
        }

        public static void AnOperationNewerThanThePinnedApiVersionIsRefusedAndUnknownVersionsToo()
        {
            var version = new ApiVersion("api-version", "2024-06-20", new[] { "2024-06-20", "2025-01-01" });
            version.Check("getOrder", "2024-06-20");
            version.Check("getOrder", null);
            Check.Equal("refundOrder needs API version 2025-01-01 or later; this client uses 2024-06-20", Check.Throws<SdkArgumentException>(() => version.Check("refundOrder", "2025-01-01")).Message);
            Check.Throws<SdkArgumentException>(() => new ApiVersion("api-version", "1999", new[] { "2024-06-20" }).Check("getOrder", null));
        }

        private static async Task<HttpRequest> SendSpec(OperationSpec spec, byte[]? body)
        {
            var transport = new MockTransport();
            transport.Route(spec.Method, spec.Path).Reply(204);
            await Call.Send(Runtime(transport), spec, new CallArgs(None, None, None, body), null, CancellationToken.None);
            return transport.Calls().Single();
        }

        private static OperationSpec Op(string method, BodyKind? body, BodyKind? result, string? contentType = null, string? accept = null) =>
            new OperationSpec("op", method, "/op", body, result, new Dictionary<int, ErrorFactory>(), new string[0], null, contentType, accept);

        public static async Task AFormBodyIsSentUrlencoded()
        {
            var sent = await SendSpec(Op("POST", BodyKind.Form, null), System.Text.Encoding.UTF8.GetBytes("grant_type=x+y"));

            Check.Equal("application/x-www-form-urlencoded", sent.Header("content-type"));
        }

        public static async Task ContentTypeAndAcceptReplaceTheDefaults()
        {
            var json = await SendSpec(Op("POST", BodyKind.Json, BodyKind.Json, "application/merge-patch+json", "application/vnd.api+json"), new byte[] { 123, 125 });
            var bytes = await SendSpec(Op("POST", BodyKind.Bytes, null, "image/png"), new byte[] { 1 });
            var text = await SendSpec(Op("GET", null, BodyKind.Text, null, "text/csv"), null);

            Check.Equal("application/merge-patch+json", json.Header("content-type"));
            Check.Equal("application/vnd.api+json", json.Header("accept"));
            Check.Equal("image/png", bytes.Header("content-type"));
            Check.Equal("text/csv", text.Header("accept"));
        }

        public static void NoContentIsA204A205OrAnEmptyBody()
        {
            Check.True(Call.NoContent(new HttpResponse(204, null, new byte[] { 1 })), "204");
            Check.True(Call.NoContent(new HttpResponse(205, null, new byte[] { 1 })), "205");
            Check.True(Call.NoContent(new HttpResponse(200)), "empty");
            Check.True(!Call.NoContent(new HttpResponse(200, null, new byte[] { 1 })), "a body");
            Check.Equal("$: expected a JSON body, got none (status 204)", Call.NoBodyError(new HttpResponse(204)).Message);
        }
    }
}
