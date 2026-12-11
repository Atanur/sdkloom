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
    // @summary     The default transport, on System.Net.Http.HttpClient: one shared client that follows no redirects and keeps no cookies, a per-request timeout that fails as a TransportException("timeout") while the caller's own cancellation stays an OperationCanceledException, non-2xx responses returned with their body, Content-Length: 0 for an empty POST, PUT or PATCH. Proxies and TLS come from the handler; pass your own HttpClient to change them, or client certificates and trusted roots for mutual TLS.
    // @versions    >=3
    // @source      [1] https://learn.microsoft.com/en-us/dotnet/api/system.net.http.httpclient
    // @quote       [1] "HttpClient is intended to be instantiated once and reused throughout the life of an application."
    // @source      [2] https://learn.microsoft.com/en-us/dotnet/api/system.net.http.httpclienthandler.allowautoredirect
    // @quote       [2] "Gets or sets a value that indicates whether the handler should follow redirection responses."
    // @source      [3] https://learn.microsoft.com/en-us/dotnet/api/system.threading.cancellationtokensource.cancelafter
    // @quote       [3] "Schedules a cancel operation on this CancellationTokenSource after the specified number of milliseconds."
    // @source      [4] https://learn.microsoft.com/en-us/dotnet/api/system.security.cryptography.x509certificates.x509chainpolicy.customtruststore
    // @quote       [4] "Represents a collection of certificates replacing the default certificate trust."
    // @retrieved   2026-12-11
    // @tests       tests/TransportTests.cs
    // @requirement SDKL-HTTP-004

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

    /// <summary>The default transport, on HttpClient. A successful body is handed over as it arrives when the caller asks for a stream.</summary>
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

            _client = new HttpClient(handler) { Timeout = System.Threading.Timeout.InfiniteTimeSpan };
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
            try
            {
                if (options.Stream)
                {
                    var streamed = await (_client ?? Shared.Value).SendAsync(message, HttpCompletionOption.ResponseHeadersRead, timeout.Token).ConfigureAwait(false);
                    var status = (int)streamed.StatusCode;
                    if (status >= 200 && status <= 299)
                    {
                        // The timeout covered the headers; disposing the body stream ends the request.
                        var stream = await streamed.Content.ReadAsStreamAsync().ConfigureAwait(false);
                        return new HttpResponse(status, HeadersOf(streamed), Array.Empty<byte>(), new ResponseStream(stream, streamed));
                    }

                    using (streamed)
                    {
                        return new HttpResponse(status, HeadersOf(streamed), await streamed.Content.ReadAsByteArrayAsync().ConfigureAwait(false));
                    }
                }

                using var response = await (_client ?? Shared.Value).SendAsync(message, HttpCompletionOption.ResponseContentRead, timeout.Token).ConfigureAwait(false);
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
