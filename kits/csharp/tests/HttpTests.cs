using System.Collections.Generic;

namespace Sdkloom.Runtime.Tests
{
    public static class HttpTests
    {
        private static KeyValuePair<string, Json> P(string name, Json value) => new KeyValuePair<string, Json>(name, value);

        public static void HeadersAreCaseInsensitiveAndWithHeaderReplaces()
        {
            var request = new HttpRequest("GET", "http://x/").WithHeader("Accept", "a").WithHeader("accept", "b");

            Check.Equal(1, request.Headers.Count);
            Check.Equal("b", request.Header("ACCEPT"));
            Check.Equal(null, request.WithoutHeader("accept").Header("accept"));
        }

        public static void ResponsesReadAsTextAndJson()
        {
            var response = new HttpResponse(200, null, System.Text.Encoding.UTF8.GetBytes("{\"a\":1}"));

            Check.Equal("{\"a\":1}", response.Json().ToJsonString());
            Check.True(new HttpResponse(204).Json().IsNull, "an empty body is null");
            Check.Equal("{\"a\":1}", new HttpResponse(200, null, new byte[] { 0xEF, 0xBB, 0xBF, (byte)'{', (byte)'"', (byte)'a', (byte)'"', (byte)':', (byte)'1', (byte)'}' }).Json().ToJsonString());
        }

        public static void BuildsUrlsLikeTheOtherKits()
        {
            var url = Url.Build("https://api.example.com/v1/", "/orders/{id}/items", new[] { P("id", "a b/ç~") }, new[] { P("q", "x y*~"), P("n", Json.Null), P("tag", Json.Array("a", "b")), P("big", 2.0), P("flag", true) });

            Check.Equal("https://api.example.com/v1/orders/a%20b%2F%C3%A7~/items?q=x+y*%7E&tag=a&tag=b&big=2&flag=true", url);
            Check.Throws<SdkException>(() => Url.Build("http://x", "/a/{id}", new KeyValuePair<string, Json>[0], new KeyValuePair<string, Json>[0]));
        }

        public static void APathParameterOfDotsIsRefused()
        {
            foreach (var value in new[] { ".", ".." })
            {
                Check.Equal("ArgumentError", Check.Throws<SdkArgumentException>(() => Url.Build("https://a.test", "/f/{id}", new[] { P("id", value) }, new KeyValuePair<string, Json>[0])).Name);
            }
            Check.Equal("https://a.test/f/a..b", Url.Build("https://a.test", "/f/{id}", new[] { P("id", "a..b") }, new KeyValuePair<string, Json>[0]));
        }
    }
}
