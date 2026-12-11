// sdkloom C# kit: calling one operation.

using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;

namespace Sdkloom.Runtime
{
    // @block       client.call
    // @summary     Sends one operation: refuses one newer than the pinned API version, builds URL, headers and body (with the call's idempotency key), runs the middleware chain, then, around the transport, retries (client.retry) and follows redirects (client.redirect) inside each counted attempt, and turns a non-2xx response into the declared error. A stream body is passed to the transport as a stream and a stream result is asked for as one, so neither is collected in memory. The client runtime disposes the transport it owns.
    // @versions    >=3
    // @source      [1] https://www.rfc-editor.org/rfc/rfc9110#section-15.5
    // @quote       [1] "The 4xx (Client Error) class of status code indicates that the client seems to have erred."
    // @source      [2] https://learn.microsoft.com/en-us/dotnet/csharp/asynchronous-programming/
    // @quote       [2] "The Task asynchronous programming (TAP) model provides a layer of abstraction over typical asynchronous coding."
    // @retrieved   2026-12-05
    // @tests       tests/ClientTests.cs
    // @requirement SDKL-ERR-001
    // @requirement SDKL-PIPE-001
    // @requirement SDKL-OBS-001
    // @requirement SDKL-HTTP-016
    // @requirement SDKL-CALL-001
    // @requirement SDKL-LIFE-001

    /// <summary>Sends a request on to the rest of the chain.</summary>
    public delegate Task<HttpResponse> Next(HttpRequest request);

    /// <summary>Wraps every call: change the request, call next zero or more times, change the response.</summary>
    public delegate Task<HttpResponse> Middleware(HttpRequest request, Next next, Context ctx);

    /// <summary>A middleware with its configuration bound.</summary>
    public sealed class MiddlewareEntry
    {
        public MiddlewareEntry(string name, Middleware run)
        {
            Name = name;
            Run = run;
        }

        public string Name { get; }

        public Middleware Run { get; }

        /// <summary>
        /// Binds a middleware function to its configuration. Credentials are config fields the SDK user may give as a
        /// provider function: before every request the middleware handles they are resolved to text and added to the
        /// config, so the middleware only ever sees the text.
        /// </summary>
        public static MiddlewareEntry Of(string name, Middleware middleware, IReadOnlyList<KeyValuePair<string, Json>> config, IReadOnlyList<KeyValuePair<string, Credential?>>? credentials = null)
        {
            if (credentials == null || credentials.Count == 0)
            {
                return new MiddlewareEntry(name, (request, next, ctx) => middleware(request, next, ctx.WithConfig(config)));
            }

            return new MiddlewareEntry(name, async (request, next, ctx) =>
            {
                var resolved = new List<KeyValuePair<string, Json>>(config);
                foreach (var credential in credentials)
                {
                    var text = credential.Value == null ? Json.Null : Json.Str(await credential.Value.Resolve(name, credential.Key, ctx.CancellationToken).ConfigureAwait(false));
                    resolved.Add(new KeyValuePair<string, Json>(credential.Key, text));
                }

                return await middleware(request, next, ctx.WithConfig(resolved)).ConfigureAwait(false);
            });
        }
    }

    /// <summary>
    /// A secret config value given as text or as a function that returns it (a token read from a vault, say). The
    /// function runs before every request the middleware handles. Never shows its value in ToString.
    /// </summary>
    public sealed class Credential
    {
        private readonly string? _text;
        private readonly Func<CancellationToken, Task<string>>? _provider;

        /// <summary>A fixed value.</summary>
        public Credential(string text)
        {
            _text = text ?? throw new ArgumentNullException(nameof(text));
        }

        /// <summary>A value fetched before every request.</summary>
        public Credential(Func<CancellationToken, Task<string>> provider)
        {
            _provider = provider ?? throw new ArgumentNullException(nameof(provider));
        }

        public static implicit operator Credential(string text) => new Credential(text);

        /// <summary>True for a fixed empty value (an option left unset).</summary>
        public bool IsEmpty => _provider == null && string.IsNullOrEmpty(_text);

        /// <summary>The text now. A provider that throws or returns null fails the call with an error that names the middleware and field, never the value.</summary>
        public async Task<string> Resolve(string middleware, string field, CancellationToken cancellationToken)
        {
            if (_provider == null)
            {
                return _text ?? "";
            }

            string? text;
            try
            {
                text = await _provider(cancellationToken).ConfigureAwait(false);
            }
            catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
            {
                throw;
            }
            catch (Exception error)
            {
                throw new SdkException("credential " + field + " of middleware " + middleware + " failed: " + error.Message, error);
            }

            return text ?? throw new SdkException("credential " + field + " of middleware " + middleware + " failed: the provider returned null");
        }

        public override string ToString() => Redaction.Redacted;
    }

    /// <summary>What a request body or result is.</summary>
    public enum BodyKind
    {
        Json,
        Bytes,
        Stream,

        /// <summary>A result of server-sent events, read with EventStreams.Read.</summary>
        Events,

        /// <summary>A multipart/form-data body (MultipartForm.ToBody).</summary>
        Multipart,

        /// <summary>An application/x-www-form-urlencoded body (FormBody.Encode); only a request body.</summary>
        Form,

        /// <summary>A result read as text (text/plain, text/csv, application/xml); only a result.</summary>
        Text,
    }

    /// <summary>Builds the declared error for a status.</summary>
    public delegate ApiException ErrorFactory(int status, Json body, HttpResponse response);

    /// <summary>What generated code knows about one operation.</summary>
    public sealed class OperationSpec
    {
        public OperationSpec(string name, string method, string path, BodyKind? body, BodyKind? result, IReadOnlyDictionary<int, ErrorFactory> errors, IReadOnlyList<string> uses, string? since = null, string? contentType = null, string? accept = null, IReadOnlyList<string>? skip = null)
        {
            Skip = skip ?? Array.Empty<string>();
            Since = since;
            ContentType = contentType;
            Accept = accept;
            Name = name;
            Method = method;
            Path = path;
            Body = body;
            Result = result;
            Errors = errors;
            Uses = uses;
        }

        public string Name { get; }

        public string Method { get; }

        public string Path { get; }

        public BodyKind? Body { get; }

        public BodyKind? Result { get; }

        public IReadOnlyDictionary<int, ErrorFactory> Errors { get; }

        public IReadOnlyList<string> Uses { get; }

        /// <summary>SDK-wide middleware this operation does not run.</summary>
        public IReadOnlyList<string> Skip { get; }

        /// <summary>The first API version that has the operation; null for every version.</summary>
        public string? Since { get; }

        /// <summary>Replaces the default Content-Type of a JSON, bytes or stream body (application/merge-patch+json).</summary>
        public string? ContentType { get; }

        /// <summary>Replaces the default Accept header of the result kind.</summary>
        public string? Accept { get; }
    }

    /// <summary>One call's parameters; null query and header values are left out.</summary>
    public sealed class CallArgs
    {
        public CallArgs(IReadOnlyList<KeyValuePair<string, Json>> path, IReadOnlyList<KeyValuePair<string, Json>> query, IReadOnlyList<KeyValuePair<string, Json>> headers, byte[]? body, System.IO.Stream? bodyStream = null)
        {
            Path = path;
            Query = query;
            Headers = headers;
            Body = body;
            BodyStream = bodyStream;
        }

        /// <summary>A stream body, sent as it is read; null for a bytes body or none.</summary>
        public System.IO.Stream? BodyStream { get; }

        public IReadOnlyList<KeyValuePair<string, Json>> Path { get; }

        public IReadOnlyList<KeyValuePair<string, Json>> Query { get; }

        public IReadOnlyList<KeyValuePair<string, Json>> Headers { get; }

        public byte[]? Body { get; }
    }

    /// <summary>Changes one call.</summary>
    public sealed class CallOptions
    {
        public long? TimeoutMs { get; set; }

        public IReadOnlyList<KeyValuePair<string, string>> Headers { get; set; } = Array.Empty<KeyValuePair<string, string>>();

        public string? BaseUrl { get; set; }

        /// <summary>Called instead of the URL the path and query make (the next page a Link header named); see Links.Resolve.</summary>
        public string? Url { get; set; }

        /// <summary>Replaces the client's retry policy for this call; null uses the client's.</summary>
        public RetryPolicy? Retry { get; set; }

        /// <summary>Sent in the retry policy's IdempotencyHeader on every attempt, which also lets a POST or PATCH be repeated.</summary>
        public string? IdempotencyKey { get; set; }
    }

    /// <summary>Everything a client shares between calls. Thread-safe.</summary>
    public sealed class ClientRuntime : IDisposable
    {
        public ClientRuntime(string baseUrl, ITransport transport, IClock clock, IReadOnlyList<MiddlewareEntry> middleware, IReadOnlyDictionary<string, MiddlewareEntry> registry, IReadOnlyList<MiddlewareEntry> userMiddleware, IReadOnlyList<EventListener> listeners, long? timeoutMs, SdkInfo sdk, ApiVersion? apiVersion = null, IReadOnlyList<string>? allowedPaginationOrigins = null, ITracer? tracer = null, RetryPolicy? retry = null, int maxRedirects = Redirects.DefaultMaxRedirects, bool ownsTransport = false)
        {
            Retry = retry ?? new RetryPolicy();
            MaxRedirects = maxRedirects;
            _ownsTransport = ownsTransport;
            Tracer = tracer;
            ApiVersion = apiVersion;
            BaseUrl = baseUrl;
            Transport = transport;
            Clock = clock;
            State = new State(clock);
            Middleware = middleware;
            Registry = registry;
            UserMiddleware = userMiddleware;
            Listeners = listeners;
            TimeoutMs = timeoutMs;
            Sdk = sdk;
            AllowedPaginationOrigins = allowedPaginationOrigins ?? Array.Empty<string>();
        }

        private readonly bool _ownsTransport;

        public string BaseUrl { get; }

        public ITransport Transport { get; }

        /// <summary>The client's retry policy; a call's CallOptions.Retry replaces it.</summary>
        public RetryPolicy Retry { get; }

        /// <summary>How many redirects one attempt follows; 0 follows none.</summary>
        public int MaxRedirects { get; }

        /// <summary>Releases the transport when the client made it; a transport you passed in is yours to dispose.</summary>
        public void Dispose()
        {
            if (_ownsTransport && Transport is IDisposable disposable)
            {
                disposable.Dispose();
            }
        }

        public IClock Clock { get; }

        public State State { get; }

        public IReadOnlyList<MiddlewareEntry> Middleware { get; }

        public IReadOnlyDictionary<string, MiddlewareEntry> Registry { get; }

        public IReadOnlyList<MiddlewareEntry> UserMiddleware { get; }

        public IReadOnlyList<EventListener> Listeners { get; }

        /// <summary>Starts a span per call and sends its traceparent; null for none.</summary>
        public ITracer? Tracer { get; }

        public long? TimeoutMs { get; }

        /// <summary>Extra origins (scheme://host[:port]) a Link pagination URL may leave BaseUrl for; same-origin is always allowed.</summary>
        public IReadOnlyList<string> AllowedPaginationOrigins { get; }

        public SdkInfo Sdk { get; }

        /// <summary>The API version the client is pinned to; null when the API has none.</summary>
        public ApiVersion? ApiVersion { get; }
    }

    /// <summary>The API version a client is pinned to (Value), the header that carries it and every version, oldest first.</summary>
    public sealed class ApiVersion
    {
        public ApiVersion(string header, string value, IReadOnlyList<string> values)
        {
            Header = header;
            Value = value;
            Values = values;
        }

        public string Header { get; }

        public string Value { get; }

        public IReadOnlyList<string> Values { get; }

        /// <summary>Refuses an operation newer than the pinned version, or a version the SDK does not know.</summary>
        public void Check(string operation, string? since)
        {
            var pinned = Values.ToList().IndexOf(Value);
            if (pinned < 0)
            {
                throw new SdkArgumentException("unknown API version " + Value + "; this SDK knows " + string.Join(", ", Values));
            }

            if (since != null && Values.ToList().IndexOf(since) > pinned)
            {
                throw new SdkArgumentException(operation + " needs API version " + since + " or later; this client uses " + Value);
            }
        }
    }

    /// <summary>A call's decoded data and the response it came from.</summary>
    public sealed class RawResult<T>
    {
        public RawResult(T data, HttpResponse response)
        {
            Data = data;
            Response = response;
        }

        public T Data { get; }

        public HttpResponse Response { get; }
    }

    /// <summary>Sends operations; generated clients call it.</summary>
    public static class Call
    {
        private static HttpRequest BuildRequest(ClientRuntime runtime, OperationSpec spec, CallArgs args, CallOptions options, RetryPolicy policy)
        {
            var baseUrl = options.BaseUrl ?? runtime.BaseUrl;
            var url = options.Url == null ? Url.Build(baseUrl, spec.Path, args.Path, args.Query) : Links.Resolve(baseUrl, options.Url);
            var accept = spec.Accept ?? (spec.Result == BodyKind.Events ? "text/event-stream" : spec.Result == BodyKind.Bytes || spec.Result == BodyKind.Stream ? "*/*" : "application/json");
            var request = new HttpRequest(spec.Method, url).WithHeader("accept", accept);
            if (runtime.ApiVersion != null)
            {
                request = request.WithHeader(runtime.ApiVersion.Header, runtime.ApiVersion.Value);
            }
            if (spec.Body.HasValue && (args.Body != null || args.BodyStream != null))
            {
                var contentType = spec.Body == BodyKind.Form
                    ? FormBody.Type
                    : spec.Body == BodyKind.Multipart
                        ? "multipart/form-data; boundary=" + MultipartForm.BoundaryOf(args.Body ?? Array.Empty<byte>())
                        : spec.ContentType ?? (spec.Body == BodyKind.Json ? "application/json" : "application/octet-stream");
                request = request.WithHeader("content-type", contentType);
            }

            foreach (var header in args.Headers.Where(header => !header.Value.IsNull))
            {
                request = request.WithHeader(header.Key, Url.Scalar(header.Value));
            }

            foreach (var header in options.Headers)
            {
                request = request.WithHeader(header.Key, header.Value);
            }

            if (options.IdempotencyKey != null)
            {
                request = request.WithHeader(policy.IdempotencyHeader, options.IdempotencyKey);
            }

            return args.BodyStream != null ? request.WithBodyStream(args.BodyStream) : request.WithBody(args.Body);
        }

        /// <summary>
        /// A response with nothing to read: a 204 or 205, or an empty body. A result that is optional is absent then; a
        /// required one is a decode error (see NoBodyError) and a text result is the empty string.
        /// </summary>
        public static bool NoContent(HttpResponse response) => response.Status == 204 || response.Status == 205 || response.Body.Length == 0;

        /// <summary>The DecodeException of a required JSON result whose response has no body.</summary>
        public static DecodeException NoBodyError(HttpResponse response) => new DecodeException("$", "expected a JSON body, got none (status " + response.Status + ")");

        private static ApiException ErrorFor(OperationSpec spec, HttpResponse response)
        {
            Json body;
            try
            {
                body = response.Json();
            }
            catch (SdkException)
            {
                body = Json.Str(response.Text());
            }

            return spec.Errors.TryGetValue(response.Status, out var factory) ? factory(response.Status, body, response) : new ApiException("ApiError", response.Status, body, response);
        }

        private static Task<HttpResponse> RunChain(IReadOnlyList<Middleware> handlers, int index, HttpRequest request, Context ctx, Next last) =>
            index >= handlers.Count ? last(request) : handlers[index](request, next => RunChain(handlers, index + 1, next, ctx, last), ctx);

        /// <summary>Sends one operation through the middleware chain; returns the 2xx response, or throws the error for any other.</summary>
        public static async Task<HttpResponse> Send(ClientRuntime runtime, OperationSpec spec, CallArgs args, CallOptions? options, CancellationToken cancellationToken)
        {
            var settings = options ?? new CallOptions();
            runtime.ApiVersion?.Check(spec.Name, spec.Since);
            var policy = settings.Retry ?? runtime.Retry;
            var request = BuildRequest(runtime, spec, args, settings, policy);
            var timeoutMs = settings.TimeoutMs ?? runtime.TimeoutMs;
            var sendOptions = new SendOptions(timeoutMs, cancellationToken, spec.Result == BodyKind.Events || spec.Result == BodyKind.Stream);
            Task<HttpResponse> Transmit(HttpRequest current) => runtime.Transport.Send(current, sendOptions);
            Task<HttpResponse> Attempt(HttpRequest current) => Redirects.Follow(runtime.MaxRedirects, current, Transmit);
            var operation = new OperationInfo(spec.Name, spec.Method, spec.Path);
            var observer = Observe.Begin(runtime.Listeners, runtime.Clock, runtime.Tracer, operation, request);
            var ctx = new Context(Array.Empty<KeyValuePair<string, Json>>(), operation, runtime.Clock, runtime.State, runtime.Sdk, runtime.Listeners, Transmit, cancellationToken, timeoutMs);
            var handlers = runtime.Middleware.Where(entry => !spec.Skip.Contains(entry.Name)).Select(entry => entry.Run).ToList();
            foreach (var name in spec.Uses)
            {
                handlers.Add(runtime.Registry.TryGetValue(name, out var found) ? found.Run : throw new SdkException("unknown middleware " + name));
            }

            handlers.AddRange(runtime.UserMiddleware.Select(entry => entry.Run));
            // After the middleware and around the transport: each attempt is counted by the observer and follows its own redirects.
            var counted = observer.Wrap(Attempt);
            Task<HttpResponse> Last(HttpRequest current) => Retries.Run(policy, runtime.Clock, cancellationToken, current, counted);
            HttpResponse response;
            try
            {
                response = await RunChain(handlers, 0, observer.Request, ctx, Last).ConfigureAwait(false);
            }
            catch (Exception error)
            {
                observer.Fail(error);
                throw;
            }

            if (response.Status < 200 || response.Status > 299)
            {
                var failure = ErrorFor(spec, response);
                observer.Fail(failure);
                throw failure;
            }

            observer.Ok(response);
            return response;
        }
    }

    // @end
}
