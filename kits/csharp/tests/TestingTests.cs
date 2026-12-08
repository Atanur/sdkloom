using System;
using System.Threading;
using System.Threading.Tasks;

namespace Sdkloom.Runtime.Tests
{
    public static class TestingTests
    {
        private static Task<HttpResponse> Get(MockTransport transport, string url) => transport.Send(new HttpRequest("GET", url), new SendOptions(null, CancellationToken.None));

        public static async Task RoutesMatchTemplatesAndLaterRoutesWin()
        {
            var transport = new MockTransport();
            transport.Route("GET", "/a/{id}").Reply(200);
            transport.Route("GET", "/a/{id}", request => request.Url.EndsWith("/2", StringComparison.Ordinal)).Reply(201);

            Check.Equal(200, (await Get(transport, "http://x/a/1?q=1")).Status);
            Check.Equal(201, (await Get(transport, "http://x/a/2")).Status);
            Check.Equal("no mock for GET /b", (await Check.ThrowsAsync<SdkException>(() => Get(transport, "http://x/b"))).Message);
            Check.Equal(3, transport.Calls().Count);
        }

        public static async Task AnswersAreUsedInOrderAndTheLastRepeats()
        {
            var transport = new MockTransport();
            var route = transport.Route("GET", "/a").Reply(500).Reply(200);

            Check.Equal(500, (await Get(transport, "http://x/a")).Status);
            Check.Equal(200, (await Get(transport, "http://x/a")).Status);
            Check.Equal(200, (await Get(transport, "http://x/a")).Status);
            Check.Equal(3, route.Calls().Count);
        }

        public static async Task OperationMocksCheckValuesAndSimulateFailures()
        {
            var transport = new MockTransport();
            var mock = new OperationMock<long>("count", transport.Route("GET", "/count"), Decode.Integer, value => Json.Int(value));
            var strict = new OperationMock<string>("name", transport.Route("GET", "/name"), Decode.String, value => Json.Int(1));

            mock.Fails(503, Json.Object(("message", "down"))).Then().Returns(3);
            mock.When(request => request.Url.Contains("special")).Raises(new TransportException("network", null));

            Check.Equal(503, (await Get(transport, "http://x/count")).Status);
            Check.Equal("3", (await Get(transport, "http://x/count")).Text());
            await Check.ThrowsAsync<TransportException>(() => Get(transport, "http://x/count?special"));
            Check.Equal("name mock: $: expected a string, got number 1", Check.Throws<InvalidOperationException>(() => strict.Returns("x")).Message);
        }

        public static async Task ARouteWithAnswersBeatsALaterOneWithout()
        {
            var transport = new MockTransport();
            transport.Route("GET", "/users/me").Reply(200);
            var byId = transport.Route("GET", "/users/{id}");

            Check.Equal(200, (await Get(transport, "http://x/users/me")).Status);
            await Check.ThrowsAsync<SdkException>(() => Get(transport, "http://x/users/7"));
            byId.Reply(204);
            Check.Equal(204, (await Get(transport, "http://x/users/me")).Status);
        }

        public static async Task FakeClockMovesOnlyWhenToldTo()
        {
            var clock = new FakeClock(5);
            await clock.Sleep(10);
            clock.Advance(1);

            Check.Equal(16L, clock.Now());
        }
        public static async Task AReservedPlaceholderSpansSegmentsInUrlsAndRoutes()
        {
            var transport = new MockTransport();
            transport.Route("GET", "/files/{+path}/meta").Reply(200);
            Check.Equal(200, (await Get(transport, "https://a.test/files/a/b/meta").ConfigureAwait(false)).Status);
            await Check.ThrowsAsync<SdkException>(() => Get(transport, "https://a.test/files/meta")).ConfigureAwait(false);
            Check.Equal("https://a.test/files/docs/a%20b/%C3%A7.txt", Url.Build("https://a.test", "/files/{+path}", new[] { new System.Collections.Generic.KeyValuePair<string, Json>("path", "docs/a b/\u00e7.txt") }, new System.Collections.Generic.KeyValuePair<string, Json>[0]));
            Check.Throws<SdkArgumentException>(() => Url.Build("https://a.test", "/files/{+path}", new[] { new System.Collections.Generic.KeyValuePair<string, Json>("path", "docs/../secret") }, new System.Collections.Generic.KeyValuePair<string, Json>[0]));
        }


        public static async Task ATextMockAnswersTheTextAsTextPlain()
        {
            var transport = new MockTransport();
            new OperationMock<string>("export", transport.Route("GET", "/export"), null, null).ReturnsText("id,name\r\n");

            var response = await Get(transport, "http://x/export");

            Check.Equal("id,name\r\n", response.Text());
            Check.Equal("text/plain; charset=utf-8", response.Header("content-type"));
        }
    }
}
