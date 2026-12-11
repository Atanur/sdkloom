// @requirement SDKL-HTTP-014
using System;
using System.Collections.Generic;
using System.Linq;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

namespace Sdkloom.Runtime.Tests
{
    public static class RedirectTests
    {
        private static readonly KeyValuePair<string, Json>[] None = new KeyValuePair<string, Json>[0];

        private static OperationSpec Spec(string method) =>
            new OperationSpec("op", method, "/things", method == "GET" ? (BodyKind?)null : BodyKind.Json, BodyKind.Json, new Dictionary<int, ErrorFactory>(), new string[0]);

        private static ClientRuntime Runtime(ITransport transport, int maxRedirects = Redirects.DefaultMaxRedirects, RetryPolicy? retry = null, IReadOnlyList<EventListener>? listeners = null) =>
            new ClientRuntime("http://api.test", transport, new FakeClock(), new MiddlewareEntry[0], new Dictionary<string, MiddlewareEntry>(), new MiddlewareEntry[0], listeners ?? new EventListener[0], null, new SdkInfo("t", "1", "csharp"), retry: retry, maxRedirects: maxRedirects);

        private static Task<HttpResponse> Send(ClientRuntime runtime, string method = "GET", CallOptions? options = null, byte[]? body = null) =>
            Call.Send(runtime, Spec(method), new CallArgs(None, None, None, body), options, CancellationToken.None);

        private static CallOptions Credentials(string? baseUrl = null) =>
            new CallOptions
            {
                BaseUrl = baseUrl,
                Headers = new[]
                {
                    new KeyValuePair<string, string>("Authorization", "Bearer t"),
                    new KeyValuePair<string, string>("cookie", "s=1"),
                    new KeyValuePair<string, string>("Proxy-Authorization", "Basic x"),
                    new KeyValuePair<string, string>("x-keep", "yes"),
                },
            };

        /// <summary>Answers each call with the next response in order (the last repeats).</summary>
        private static ScriptedTransport Script(params HttpResponse[] answers) =>
            new ScriptedTransport((request, number) => answers[Math.Min(number - 1, answers.Length - 1)]);

        private static HttpResponse Redirect(int status, string location) => ScriptedTransport.Reply(status, "location", location);

        public static async Task ASameOriginRedirectIsFollowedAndKeepsItsHeaders()
        {
            var transport = Script(Redirect(302, "/moved?x=1"), ScriptedTransport.Reply(200));

            var response = await Send(Runtime(transport), "GET", Credentials());

            Check.Equal(200, response.Status);
            Check.Equal("http://api.test/things", transport.Calls[0].Url);
            Check.Equal("http://api.test/moved?x=1", transport.Calls[1].Url);
            Check.Equal("Bearer t", transport.Calls[1].Header("authorization"));
            Check.Equal("s=1", transport.Calls[1].Header("cookie"));
        }

        public static async Task LocationIsResolvedAgainstTheUrlOfTheRequestThatGotIt()
        {
            var transport = Script(Redirect(301, "../other"), Redirect(301, "http://API.test:80/abs#frag"), Redirect(302, "next"), ScriptedTransport.Reply(200));

            await Send(Runtime(transport));

            Check.Equal("http://api.test/other", transport.Calls[1].Url);
            Check.Equal("http://api.test/abs", transport.Calls[2].Url);
            Check.Equal("http://api.test/next", transport.Calls[3].Url);
        }

        public static async Task ACrossOriginRedirectDropsCredentialsForGood()
        {
            var transport = Script(Redirect(302, "http://other.test/x"), Redirect(302, "http://api.test/back"), ScriptedTransport.Reply(200));

            await Send(Runtime(transport), "GET", Credentials());

            Check.Equal("Bearer t", transport.Calls[0].Header("authorization"));
            foreach (var hop in new[] { 1, 2 })
            {
                Check.Equal(null, transport.Calls[hop].Header("authorization"), "hop " + hop);
                Check.Equal(null, transport.Calls[hop].Header("Cookie"), "hop " + hop);
                Check.Equal(null, transport.Calls[hop].Header("proxy-authorization"), "hop " + hop);
                Check.Equal("yes", transport.Calls[hop].Header("x-keep"), "hop " + hop);
            }
        }

        public static async Task AnotherPortOrSchemeIsAnotherOrigin()
        {
            var port = Script(Redirect(302, "http://api.test:8080/x"), ScriptedTransport.Reply(200));
            var scheme = Script(Redirect(302, "https://api.test/x"), ScriptedTransport.Reply(200));

            await Send(Runtime(port), "GET", Credentials());
            await Send(Runtime(scheme), "GET", Credentials());

            Check.Equal(null, port.Calls[1].Header("authorization"), "port 8080");
            Check.Equal(null, scheme.Calls[1].Header("authorization"), "https");
            Check.Equal("https://api.test/x", scheme.Calls[1].Url);
        }

        public static async Task AnHttpsRequestIsNeverRedirectedToHttp()
        {
            var transport = Script(Redirect(302, "http://api.test/x"), ScriptedTransport.Reply(200));

            var error = await Check.ThrowsAsync<ApiException>(() => Send(Runtime(transport), "GET", Credentials("https://api.test")));

            Check.Equal(302, error.Status);
            Check.Equal(1, transport.Calls.Count);
        }

        public static async Task A303AfterAPostBecomesAGetWithoutBodyOrContentHeaders()
        {
            var transport = Script(Redirect(303, "/result"), ScriptedTransport.Reply(200));

            await Send(Runtime(transport), "POST", null, Encoding.UTF8.GetBytes("{\"a\":1}"));

            Check.Equal("POST", transport.Calls[0].Method);
            Check.Equal("application/json", transport.Calls[0].Header("content-type"));
            Check.Equal("GET", transport.Calls[1].Method);
            Check.Equal(null, transport.Calls[1].Body);
            Check.Equal(null, transport.Calls[1].Header("content-type"));
            Check.Equal(null, transport.Calls[1].Header("content-length"));
        }

        public static async Task A301Or302AfterAPostBecomesAGetButAGetStaysAGet()
        {
            var post = Script(Redirect(301, "/b"), ScriptedTransport.Reply(200));
            var get = Script(Redirect(302, "/b"), ScriptedTransport.Reply(200));

            await Send(Runtime(post), "POST", null, Encoding.UTF8.GetBytes("{}"));
            await Send(Runtime(get));

            Check.Equal("GET", post.Calls[1].Method);
            Check.Equal(null, post.Calls[1].Body);
            Check.Equal("GET", get.Calls[1].Method);
        }

        public static async Task A307And308KeepTheMethodAndTheBody()
        {
            foreach (var status in new[] { 307, 308 })
            {
                var transport = Script(Redirect(status, "/again"), ScriptedTransport.Reply(200));

                await Send(Runtime(transport), "PUT", null, Encoding.UTF8.GetBytes("{\"a\":1}"));

                Check.Equal("PUT", transport.Calls[1].Method, "status " + status);
                Check.Equal("{\"a\":1}", transport.Calls[1].Text(), "status " + status);
                Check.Equal("application/json", transport.Calls[1].Header("content-type"), "status " + status);
            }
        }

        public static async Task TheLimitEndsWithTheLastRedirectAsAnApiException()
        {
            var one = Script(Redirect(302, "/a"), Redirect(302, "/b"), ScriptedTransport.Reply(200));
            var none = Script(Redirect(302, "/a"), ScriptedTransport.Reply(200));
            var standard = Script(Redirect(302, "/a"));

            var limited = await Check.ThrowsAsync<ApiException>(() => Send(Runtime(one, 1)));
            var off = await Check.ThrowsAsync<ApiException>(() => Send(Runtime(none, 0)));
            await Check.ThrowsAsync<ApiException>(() => Send(Runtime(standard)));

            Check.Equal(302, limited.Status);
            Check.Equal("/b", limited.Response.Header("location"));
            Check.Equal(2, one.Calls.Count);
            Check.Equal(302, off.Status);
            Check.Equal(1, none.Calls.Count);
            Check.Equal(6, standard.Calls.Count, "the default is 5 redirects");
        }

        public static async Task ARedirectWithoutALocationOrToAnotherSchemeIsReturnedAsIs()
        {
            var missing = Script(ScriptedTransport.Reply(302), ScriptedTransport.Reply(200));
            var ftp = Script(Redirect(302, "ftp://files.test/x"), ScriptedTransport.Reply(200));

            await Check.ThrowsAsync<ApiException>(() => Send(Runtime(missing)));
            await Check.ThrowsAsync<ApiException>(() => Send(Runtime(ftp)));

            Check.Equal(1, missing.Calls.Count);
            Check.Equal(1, ftp.Calls.Count);
        }

        public static async Task AnUnfollowedStatusLike304IsNotARedirect()
        {
            var transport = Script(Redirect(304, "/x"));

            var error = await Check.ThrowsAsync<ApiException>(() => Send(Runtime(transport)));

            Check.Equal(304, error.Status);
            Check.Equal(1, transport.Calls.Count);
        }

        public static async Task RedirectsStayInsideOneAttemptAndARetryStartsFromTheOriginalRequest()
        {
            var names = new List<string>();
            var transport = new ScriptedTransport((request, number) =>
                number == 1 ? Redirect(302, "/moved") : number == 2 ? ScriptedTransport.Reply(503) : ScriptedTransport.Reply(200));
            var policy = new RetryPolicy { MaxRetries = 1, InitialDelayMs = 1, Jitter = false };
            var listeners = new EventListener[] { (name, fields) => names.Add(name) };

            var response = await Send(Runtime(transport, Redirects.DefaultMaxRedirects, policy, listeners));

            Check.Equal(200, response.Status);
            Check.Equal("http://api.test/things", transport.Calls[0].Url);
            Check.Equal("http://api.test/moved", transport.Calls[1].Url);
            Check.Equal("http://api.test/things", transport.Calls[2].Url);
            Check.Equal(1, names.Count(name => name == Observe.RequestRetry), "two attempts, however many hops");
        }
    }
}
