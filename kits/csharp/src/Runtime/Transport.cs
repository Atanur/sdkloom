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
    // @summary     The default transport, on System.Net.Http.HttpClient: one client per transport (on SocketsHttpHandler with a PooledConnectionLifetime where the runtime has it, so DNS changes are seen) that follows no redirects and keeps no cookies and is released by Dispose, a per-request timeout that fails as a TransportException("timeout") while the caller's own cancellation stays an OperationCanceledException, non-2xx responses returned with their body, Content-Length: 0 for an empty POST, PUT or PATCH. Proxies and TLS come from the handler; pass your own HttpClient to change them.
    // @versions    >=3
    // @source      [1] https://learn.microsoft.com/en-us/dotnet/api/system.net.http.httpclient
    // @quote       [1] "HttpClient is intended to be instantiated once and reused throughout the life of an application."
    // @source      [2] https://learn.microsoft.com/en-us/dotnet/api/system.net.http.httpclienthandler.allowautoredirect
    // @quote       [2] "Gets or sets a value that indicates whether the handler should follow redirection responses."
    // @source      [3] https://learn.microsoft.com/en-us/dotnet/api/system.threading.cancellationtokensource.cancelafter
    // @quote       [3] "Schedules a cancel operation on this CancellationTokenSource after the specified number of milliseconds."
    // @source      [4] https://learn.microsoft.com/en-us/dotnet/api/system.net.http.socketshttphandler.pooledconnectionlifetime
    // @quote       [4] "Gets or sets how long a connection can be in the pool to be considered reusable."
    // @source      [5] https://learn.microsoft.com/en-us/dotnet/api/system.idisposable
    // @quote       [5] "Provides a mechanism for releasing unmanaged resources."
    // @retrieved   2026-12-11
    // @tests       tests/TransportTests.cs
    // @requirement SDKL-HTTP-004
    // @requirement SDKL-HTTP-014
    // @requirement SDKL-HTTP-015
    // @requirement SDKL-LIFE-001

    /// <summary>How one request is sent.</summary>
    public sealed class SendOptions
    {
        public SendOptions(long? timeoutMs, CancellationToken cancellationToken, bool stream = false)
        {
            TimeoutMs = timeoutMs;
            CancellationToken = cancellationToken;
            Stream = stream;
        }

        /// <summary>Bounds the whole exchange; for a stream, only the wait for the response headers.</summary>
        public long? TimeoutMs { get; }

        /// <summary>Hand a successful response's body over as it arrives, in HttpResponse.Stream (event streams).</summary>
        public bool Stream { get; }

        public CancellationToken CancellationToken { get; }
    }

    /// <summary>Sends one request and returns its response, whatever the status; it fails only without a response.</summary>
    public interface ITransport
    {
        Task<HttpResponse> Send(HttpRequest request, SendOptions options);
    }

    /// <summary>
    /// The default transport, on HttpClient. A successful body is handed over as it arrives when the caller asks for a
    /// stream. Dispose releases the connections of the client it made itself, never a client you passed in.
    /// </summary>
    public sealed class HttpClientTransport : ITransport, IDisposable
    {
        /// <summary>How long a pooled connection is reused before it is replaced, so that DNS changes are seen.</summary>
        private static readonly TimeSpan PooledConnectionLifetime = TimeSpan.FromMinutes(2);

        private static readonly string[] Restricted = { "host", "connection", "content-length", "transfer-encoding" };
        private static readonly string[] BodyMethods = { "POST", "PUT", "PATCH" };
        private readonly HttpClient? _given;
        private readonly object _gate = new object();
        private HttpClient? _owned;
        private bool _disposed;

        /// <summary>Uses the given client (you dispose it), or a client of its own that follows no redirects.</summary>
        public HttpClientTransport(HttpClient? client = null)
        {
            _given = client;
        }

        /// <summary>Releases the connections of the client this transport made; a client passed to the constructor is left alone.</summary>
        public void Dispose()
        {
            lock (_gate)
            {
                _disposed = true;
                _owned?.Dispose();
                _owned = null;
            }
        }

        private HttpClient Client()
        {
            if (_given != null)
            {
                return _given;
            }

            lock (_gate)
            {
                if (_disposed)
                {
                    throw new ObjectDisposedException(nameof(HttpClientTransport));
                }

                return _owned ??= new HttpClient(CreateHandler()) { Timeout = System.Threading.Timeout.InfiniteTimeSpan };
            }
        }

        /// <summary>
        /// SocketsHttpHandler (no redirects, no cookies, a pooled connection lifetime) where the runtime has it (.NET Core 2.1
        /// and later; the library targets netstandard2.1, which does not reference it, so it is found by name), else an
        /// HttpClientHandler without redirects and cookies.
        /// </summary>
        private static HttpMessageHandler CreateHandler()
        {
            var type = typeof(HttpClientHandler).Assembly.GetType("System.Net.Http.SocketsHttpHandler", false);
            var property = type?.GetProperty("PooledConnectionLifetime");
            if (type != null && property != null && type.GetProperty("AllowAutoRedirect") != null && type.GetProperty("UseCookies") != null)
            {
                try
                {
                    if (Activator.CreateInstance(type) is HttpMessageHandler sockets)
                    {
                        property.SetValue(sockets, PooledConnectionLifetime);
                        type.GetProperty("AllowAutoRedirect")!.SetValue(sockets, false);
                        type.GetProperty("UseCookies")!.SetValue(sockets, false);
                        return sockets;
                    }
                }
                catch (Exception error) when (error is System.Reflection.TargetInvocationException || error is MissingMethodException || error is MemberAccessException || error is NotSupportedException || error is ArgumentException)
                {
                    // A trimmed or restricted runtime without the handler's members: the portable handler below is the fallback.
                }
            }

            return new HttpClientHandler { AllowAutoRedirect = false, UseCookies = false };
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
            var client = Client();
            try
            {
                if (options.Stream)
                {
                    var streamed = await client.SendAsync(message, HttpCompletionOption.ResponseHeadersRead, timeout.Token).ConfigureAwait(false);
                    var handedOver = false;
                    try
                    {
                        var status = (int)streamed.StatusCode;
                        if (status >= 200 && status <= 299)
                        {
                            // The timeout covered the headers; disposing the body stream ends the request.
                            var stream = await streamed.Content.ReadAsStreamAsync().ConfigureAwait(false);
                            var result = new HttpResponse(status, HeadersOf(streamed), Array.Empty<byte>(), new ResponseStream(stream, streamed));
                            handedOver = true;
                            return result;
                        }

                        return new HttpResponse(status, HeadersOf(streamed), await streamed.Content.ReadAsByteArrayAsync().ConfigureAwait(false));
                    }
                    finally
                    {
                        // Until the response is handed to the caller, a failure (or an error status) must not leak its connection.
                        if (!handedOver)
                        {
                            streamed.Dispose();
                        }
                    }
                }

                using var response = await client.SendAsync(message, HttpCompletionOption.ResponseContentRead, timeout.Token).ConfigureAwait(false);
                var body = await response.Content.ReadAsByteArrayAsync().ConfigureAwait(false);
                return new HttpResponse((int)response.StatusCode, HeadersOf(response), body);
            }
            catch (OperationCanceledException error) when (timeout.IsCancellationRequested && !options.CancellationToken.IsCancellationRequested)
            {
                throw new TransportException("timeout", error);
            }
            catch (HttpRequestException error)
            {
                throw new TransportException("network", error);
            }
            catch (System.IO.IOException error)
            {
                // A body that ends before its Content-Length, or a connection that closed while it was read.
                throw new TransportException("network", error);
            }
        }

        private static KeyValuePair<string, string>[] HeadersOf(HttpResponseMessage response) =>
            response.Headers.Concat(response.Content.Headers)
                .SelectMany(header => header.Value.Select(value => new KeyValuePair<string, string>(header.Key.ToLowerInvariant(), value)))
                .ToArray();

        /// <summary>A response body that also disposes its response, and reports failed reads as TransportException.</summary>
        private sealed class ResponseStream : System.IO.Stream
        {
            private readonly System.IO.Stream _inner;
            private readonly HttpResponseMessage _response;

            public ResponseStream(System.IO.Stream inner, HttpResponseMessage response)
            {
                _inner = inner;
                _response = response;
            }

            public override bool CanRead => true;

            public override bool CanSeek => false;

            public override bool CanWrite => false;

            public override long Length => throw new NotSupportedException();

            public override long Position
            {
                get => throw new NotSupportedException();
                set => throw new NotSupportedException();
            }

            public override int Read(byte[] buffer, int offset, int count)
            {
                try
                {
                    return _inner.Read(buffer, offset, count);
                }
                catch (System.IO.IOException error)
                {
                    throw new TransportException("network", error);
                }
            }

            public override async Task<int> ReadAsync(byte[] buffer, int offset, int count, CancellationToken cancellationToken)
            {
                try
                {
                    return await _inner.ReadAsync(buffer, offset, count, cancellationToken).ConfigureAwait(false);
                }
                catch (System.IO.IOException error)
                {
                    throw new TransportException("network", error);
                }
                catch (HttpRequestException error)
                {
                    throw new TransportException("network", error);
                }
            }

            public override void Flush()
            {
            }

            public override long Seek(long offset, System.IO.SeekOrigin origin) => throw new NotSupportedException();

            public override void SetLength(long value) => throw new NotSupportedException();

            public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();

            protected override void Dispose(bool disposing)
            {
                if (disposing)
                {
                    _inner.Dispose();
                    _response.Dispose();
                }

                base.Dispose(disposing);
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
