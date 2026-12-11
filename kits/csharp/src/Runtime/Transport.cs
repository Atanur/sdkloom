// sdkloom C# kit: the transport that sends requests.

using System;
using System.Collections.Generic;
using System.Linq;
using System.Net.Http;
using System.Net.Security;
using System.Security.Cryptography.X509Certificates;
using System.Threading;
using System.Threading.Tasks;

namespace Sdkloom.Runtime
{
    // @block       transport.httpclient
    // @summary     The default transport, on System.Net.Http.HttpClient: one client per transport (on SocketsHttpHandler with a PooledConnectionLifetime where the runtime has it, so DNS changes are seen) that follows no redirects and keeps no cookies and is released by Dispose, a per-request timeout that fails as a TransportException("timeout") while the caller's own cancellation stays an OperationCanceledException, non-2xx responses returned with their body, Content-Length: 0 for an empty POST, PUT or PATCH. A streamed request body is sent as it is read (chunked unless the stream can seek, never collected in memory; a seekable stream is rewound for each send, one that cannot seek is sent once) and a successful body is handed over as it arrives when the caller asks for a stream. Proxies and TLS come from the handler; pass your own HttpClient to change them, or client certificates and trusted roots for mutual TLS.
    // @versions    >=3
    // @source      [1] https://learn.microsoft.com/en-us/dotnet/api/system.net.http.httpclient
    // @quote       [1] "HttpClient is intended to be instantiated once and reused throughout the life of an application."
    // @source      [2] https://learn.microsoft.com/en-us/dotnet/api/system.net.http.httpclienthandler.allowautoredirect
    // @quote       [2] "Gets or sets a value that indicates whether the handler should follow redirection responses."
    // @source      [3] https://learn.microsoft.com/en-us/dotnet/api/system.threading.cancellationtokensource.cancelafter
    // @quote       [3] "Schedules a cancel operation on this CancellationTokenSource after the specified number of milliseconds."
    // @source      [4] https://learn.microsoft.com/en-us/dotnet/api/system.net.http.streamcontent
    // @quote       [4] "Provides HTTP content based on a stream."
    // @source      [5] https://learn.microsoft.com/en-us/dotnet/api/system.net.http.httpcompletionoption
    // @quote       [5] "The operation should complete as soon as a response is available and headers are read. The content is not read yet."
    // @source      [6] https://learn.microsoft.com/en-us/dotnet/api/system.security.cryptography.x509certificates.x509chainpolicy.customtruststore
    // @quote       [6] "Represents a collection of certificates replacing the default certificate trust."
    // @source      [7] https://learn.microsoft.com/en-us/dotnet/api/system.net.http.socketshttphandler.pooledconnectionlifetime
    // @quote       [7] "Gets or sets how long a connection can be in the pool to be considered reusable."
    // @source      [8] https://learn.microsoft.com/en-us/dotnet/api/system.idisposable
    // @quote       [8] "Provides a mechanism for releasing unmanaged resources."
    // @retrieved   2026-12-11
    // @tests       tests/TransportTests.cs
    // @requirement SDKL-HTTP-004
    // @requirement SDKL-HTTP-014
    // @requirement SDKL-HTTP-015
    // @requirement SDKL-HTTP-016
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
        // Where each seekable request stream started, so a resend (a retry) reads it from the start again.
        private static readonly System.Runtime.CompilerServices.ConditionalWeakTable<System.IO.Stream, System.Runtime.CompilerServices.StrongBox<long>> Starts =
            new System.Runtime.CompilerServices.ConditionalWeakTable<System.IO.Stream, System.Runtime.CompilerServices.StrongBox<long>>();

        // Request streams that cannot seek and were already sent: sending one again would send what is left, or nothing.
        private static readonly System.Runtime.CompilerServices.ConditionalWeakTable<System.IO.Stream, object> Sent =
            new System.Runtime.CompilerServices.ConditionalWeakTable<System.IO.Stream, object>();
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

        /// <summary>
        /// Mutual TLS on the default client settings (no redirects, no cookies): clientCertificates are offered to the
        /// server, and trustedRoots, when given, are the certificate authorities that must have issued the server's
        /// certificate (instead of the system's). With both null this is the shared default client.
        /// </summary>
        public HttpClientTransport(X509Certificate2Collection? clientCertificates, X509Certificate2Collection? trustedRoots)
        {
            if (clientCertificates == null && trustedRoots == null)
            {
                return;
            }

            var handler = new HttpClientHandler { AllowAutoRedirect = false, UseCookies = false };
            if (clientCertificates != null)
            {
                handler.ClientCertificateOptions = ClientCertificateOption.Manual;
                handler.ClientCertificates.AddRange(clientCertificates);
            }

            if (trustedRoots != null)
            {
                var roots = new X509Certificate2Collection();
                roots.AddRange(trustedRoots);
                handler.ServerCertificateCustomValidationCallback = (message, certificate, chain, errors) => TrustsServer(roots, certificate, chain, errors);
            }

            _owned = new HttpClient(handler) { Timeout = System.Threading.Timeout.InfiniteTimeSpan };
        }

        /// <summary>True when the server's certificate chains to one of the roots and its name matches.</summary>
        internal static bool TrustsServer(X509Certificate2Collection roots, X509Certificate2? certificate, X509Chain? chain, SslPolicyErrors errors)
        {
            // Chain problems are judged against the roots below; a missing certificate or a wrong host name still fails.
            if (certificate == null || (errors & ~SslPolicyErrors.RemoteCertificateChainErrors) != SslPolicyErrors.None)
            {
                return false;
            }

            using var custom = new X509Chain();
            custom.ChainPolicy.RevocationMode = chain?.ChainPolicy.RevocationMode ?? X509RevocationMode.Online;
            if (chain != null)
            {
                foreach (var element in chain.ChainElements.Cast<X509ChainElement>().Skip(1))
                {
                    custom.ChainPolicy.ExtraStore.Add(element.Certificate);
                }
            }
#if NET5_0_OR_GREATER
            custom.ChainPolicy.TrustMode = X509ChainTrustMode.CustomRootTrust;
            custom.ChainPolicy.CustomTrustStore.AddRange(roots);
            return custom.Build(certificate);
#else
            // No custom trust store on this target framework: accept an unknown root, then require it to be one of ours.
            custom.ChainPolicy.VerificationFlags = X509VerificationFlags.AllowUnknownCertificateAuthority;
            custom.ChainPolicy.ExtraStore.AddRange(roots);
            if (!custom.Build(certificate) || custom.ChainElements.Count == 0)
            {
                return false;
            }

            var root = custom.ChainElements[custom.ChainElements.Count - 1].Certificate;
            return roots.Cast<X509Certificate2>().Any(candidate => candidate.Thumbprint == root.Thumbprint);
#endif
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
            if (request.BodyStream != null)
            {
                message.Content = new StreamContent(Claim(request.BodyStream));
            }
            else if (request.Body != null || BodyMethods.Contains(request.Method))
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

        /// <summary>
        /// The request stream ready to send from its start, wrapped so sending does not dispose it (it is the caller's). A
        /// stream that cannot seek can be sent once: a second send (a retry) fails instead of sending an empty body.
        /// </summary>
        private static System.IO.Stream Claim(System.IO.Stream body)
        {
            if (body.CanSeek)
            {
                var start = Starts.GetValue(body, stream => new System.Runtime.CompilerServices.StrongBox<long>(stream.Position)).Value;
                body.Position = start;
            }
            else
            {
                lock (Sent)
                {
                    if (Sent.TryGetValue(body, out _))
                    {
                        throw new InvalidOperationException("a streamed request body can be sent once");
                    }

                    Sent.Add(body, Sent);
                }
            }

            return new KeptStream(body);
        }

        /// <summary>The caller's request stream, read through without disposing it.</summary>
        private sealed class KeptStream : System.IO.Stream
        {
            private readonly System.IO.Stream _inner;

            public KeptStream(System.IO.Stream inner)
            {
                _inner = inner;
            }

            public override bool CanRead => true;

            public override bool CanSeek => _inner.CanSeek;

            public override bool CanWrite => false;

            public override long Length => _inner.Length;

            public override long Position
            {
                get => _inner.Position;
                set => _inner.Position = value;
            }

            public override int Read(byte[] buffer, int offset, int count) => _inner.Read(buffer, offset, count);

            public override Task<int> ReadAsync(byte[] buffer, int offset, int count, CancellationToken cancellationToken) => _inner.ReadAsync(buffer, offset, count, cancellationToken);

            public override void Flush()
            {
            }

            public override long Seek(long offset, System.IO.SeekOrigin origin) => _inner.Seek(offset, origin);

            public override void SetLength(long value) => throw new NotSupportedException();

            public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();
        }
    }

    // @end
}
