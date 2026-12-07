// @requirement SDKL-HTTP-001
// @requirement SDKL-HTTP-003
// @requirement SDKL-ERR-001
using System;
using System.Collections.Generic;
using System.Threading;

namespace Sdkloom.Runtime.Tests
{
    public static class RedactionTests
    {
        private const string Sentinel = "sk_live_SENTINEL_9f2c";

        private static List<KeyValuePair<string, string>> Credentials()
        {
            var headers = new List<KeyValuePair<string, string>>();
            foreach (var name in new[] { "Authorization", "COOKIE", "Set-Cookie", "Proxy-Authorization", "X-API-KEY" })
            {
                headers.Add(new KeyValuePair<string, string>(name, Sentinel));
            }

            headers.Add(new KeyValuePair<string, string>("Accept", "application/json"));
            return headers;
        }

        private static void Hides(string what, object value)
        {
            var text = value.ToString() ?? "";
            Check.True(!text.Contains(Sentinel), what + " leaks: " + text);
            Check.True(text.Contains("[REDACTED]"), what + " does not say it redacted: " + text);
        }

        public static void EveryCredentialHeaderIsSensitiveWhateverItsCase()
        {
            foreach (var name in new[] { "authorization", "COOKIE", "Set-Cookie", "proxy-AUTHORIZATION", "x-api-key" })
            {
                Check.True(Redaction.IsSensitiveHeader(name), name);
            }

            Check.True(!Redaction.IsSensitiveHeader("Accept"), "Accept");
            Check.Equal("[Accept: a, Authorization: [REDACTED]]", Redaction.DescribeHeaders(new[] { new KeyValuePair<string, string>("Accept", "a"), new KeyValuePair<string, string>("Authorization", Sentinel) }));
        }

        public static void ARequestAndAResponseNeverShowCredentials()
        {
            var request = new HttpRequest("GET", "http://x/", Credentials(), System.Text.Encoding.UTF8.GetBytes(Sentinel));
            var response = new HttpResponse(401, Credentials(), System.Text.Encoding.UTF8.GetBytes(Sentinel));

            Hides("request", request);
            Hides("response", response);
            Check.True(request.ToString().Contains("application/json"), "a plain header stays");
            Check.True(response.ToString().Contains("21 bytes"), response.ToString());
            Check.Equal("Bearer " + Sentinel, request.WithHeader("authorization", "Bearer " + Sentinel).Header("Authorization"));
        }

        public static void AnErrorNeverShowsTheBodyOrCredentialsOfItsResponse()
        {
            var error = new ApiException("ApiError", 401, Json.Str(Sentinel), new HttpResponse(401, Credentials(), System.Text.Encoding.UTF8.GetBytes(Sentinel)));

            Check.Equal("ApiError: HTTP 401", error.Message);
            Check.True(!error.ToString().Contains(Sentinel), error.ToString());
            Check.Equal(Sentinel, error.Body.AsString() ?? "");
            Check.Equal(Sentinel, error.Response.Header("x-api-key") ?? "");
        }

        public static void AMiddlewareContextHidesItsConfiguration()
        {
            var config = new[] { new KeyValuePair<string, Json>("apiKey", Json.Str(Sentinel)) };
            var context = new Context(config, new OperationInfo("getVault", "GET", "/vaults"), new SystemClock(), new State(new SystemClock()), new SdkInfo("vaults", "1.0.0", "csharp"), new EventListener[0], request => throw new NotSupportedException(), CancellationToken.None);

            Check.Equal("Context { Operation = getVault, Config = [REDACTED] }", context.ToString());
            Check.Equal(Sentinel, context.Config("apiKey").AsString() ?? "");
        }

        public static void DescribeRedactsSecretsAndKeepsTheRest()
        {
            var text = Redaction.Describe("Vault", ("Label", "main"), ("Token", Redaction.Secret(Sentinel)), ("Extra", Redaction.Secret(null)), ("Count", 3));

            Check.Equal("Vault { Label = main, Token = [REDACTED], Extra = null, Count = 3 }", text);
        }
    }
}
