// sdkloom C# kit: the transport that sends requests.

using System;
using System.Collections.Generic;
using System.Linq;
using System.Net.Http;
using System.Threading;
using System.Threading.Tasks;

namespace Sdkloom.Runtime
{
    // @block       transport.httpclient
    // @summary     The default transport, on System.Net.Http.HttpClient: one shared client that follows no redirects and keeps no cookies, a per-request timeout that fails as a TransportException("timeout") while the caller's own cancellation stays an OperationCanceledException, non-2xx responses returned with their body, Content-Length: 0 for an empty POST, PUT or PATCH. Proxies and TLS come from the handler; pass your own HttpClient to change them.
    // @versions    >=3
    // @source      [1] https://learn.microsoft.com/en-us/dotnet/api/system.net.http.httpclient
    // @quote       [1] "HttpClient is intended to be instantiated once and reused throughout the life of an application."
    // @source      [2] https://learn.microsoft.com/en-us/dotnet/api/system.net.http.httpclienthandler.allowautoredirect
    // @quote       [2] "Gets or sets a value that indicates whether the handler should follow redirection responses."
    // @source      [3] https://learn.microsoft.com/en-us/dotnet/api/system.threading.cancellationtokensource.cancelafter
    // @quote       [3] "Schedules a cancel operation on this CancellationTokenSource after the specified number of milliseconds."
    // @retrieved   2026-12-05
    // @tests       tests/TransportTests.cs
    // @requirement SDKL-HTTP-004

    /// <summary>How one request is sent.</summary>
    public sealed class SendOptions
    {
        public SendOptions(long? timeoutMs, CancellationToken cancellationToken)
        {
            TimeoutMs = timeoutMs;
            CancellationToken = cancellationToken;
        }

        public long? TimeoutMs { get; }

        public CancellationToken CancellationToken { get; }
    }

    /// <summary>Sends one request and returns its response, whatever the status; it fails only without a response.</summary>
    public interface ITransport
    {
        Task<HttpResponse> Send(HttpRequest request, SendOptions options);
    }

    /// <summary>The default transport, on HttpClient.</summary>
    public sealed class HttpClientTransport : ITransport
    {
        private static readonly Lazy<HttpClient> Shared = new Lazy<HttpClient>(() =>
            new HttpClient(new HttpClientHandler { AllowAutoRedirect = false, UseCookies = false }) { Timeout = System.Threading.Timeout.InfiniteTimeSpan });

        private static readonly string[] Restricted = { "host", "connection", "content-length", "transfer-encoding" };
        private static readonly string[] BodyMethods = { "POST", "PUT", "PATCH" };
        private readonly HttpClient? _client;

        /// <summary>Uses the given client, or one shared client that follows no redirects.</summary>
        public HttpClientTransport(HttpClient? client = null)
        {
            _client = client;
        }

        public async Task<HttpResponse> Send(HttpRequest request, SendOptions options)
        {
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(options.CancellationToken);
            // CancelAfter takes at most int.MaxValue milliseconds (about 24.8 days); anything longer is no limit.
            if (options.TimeoutMs.HasValue && options.TimeoutMs.Value < int.MaxValue)
            {
                timeout.CancelAfter(TimeSpan.FromMilliseconds(Math.Max(1, options.TimeoutMs.Value)));
            }

            using var message = ToMessage(request);
            try
            {
                using var response = await (_client ?? Shared.Value).SendAsync(message, HttpCompletionOption.ResponseContentRead, timeout.Token).ConfigureAwait(false);
                var body = await response.Content.ReadAsByteArrayAsync().ConfigureAwait(false);
                var headers = response.Headers.Concat(response.Content.Headers)
                    .SelectMany(header => header.Value.Select(value => new KeyValuePair<string, string>(header.Key.ToLowerInvariant(), value)))
                    .ToArray();
                return new HttpResponse((int)response.StatusCode, headers, body);
            }
            catch (OperationCanceledException error) when (timeout.IsCancellationRequested && !options.CancellationToken.IsCancellationRequested)
            {
                throw new TransportException("timeout", error);
            }
            catch (HttpRequestException error)
            {
                throw new TransportException("network", error);
            }
        }

        private static HttpRequestMessage ToMessage(HttpRequest request)
        {
            var message = new HttpRequestMessage(new HttpMethod(request.Method), request.Url);
            if (request.Body != null || BodyMethods.Contains(request.Method))
            {
                message.Content = new ByteArrayContent(request.Body ?? Array.Empty<byte>());
            }

            foreach (var header in request.Headers.Where(header => !Restricted.Contains(header.Key.ToLowerInvariant())))
            {
                if (!message.Headers.TryAddWithoutValidation(header.Key, header.Value))
                {
                    message.Content ??= new ByteArrayContent(Array.Empty<byte>());
                    message.Content.Headers.TryAddWithoutValidation(header.Key, header.Value);
                }
            }

            return message;
        }
    }

    // @end
}
