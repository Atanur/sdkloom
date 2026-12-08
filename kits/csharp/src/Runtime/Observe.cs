// sdkloom C# kit: request lifecycle events, W3C trace context and a tracer hook. No dependencies.

using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Security.Cryptography;
using System.Threading.Tasks;

namespace Sdkloom.Runtime
{
    // @block       observe.lifecycle
    // @summary     Built-in request lifecycle events (request.start, request.retry, request.end, request.error) with operation, method, path, query-free url, attempt, status, durationMs and requestId, a W3C traceparent formatter and parser, and an ITracer hook that adapts to OpenTelemetry, System.Diagnostics.ActivitySource or any logger without a dependency.
    // @versions    >=3
    // @source      [1] https://www.w3.org/TR/trace-context/
    // @quote       [1] "The traceparent HTTP header field identifies the incoming request in a tracing system."
    // @source      [2] https://learn.microsoft.com/en-us/dotnet/api/system.security.cryptography.randomnumbergenerator
    // @quote       [2] "Cryptographic random number generators create cryptographically strong random values."
    // @retrieved   2026-12-08
    // @tests       tests/ObserveTests.cs
    // @requirement SDKL-OBS-001
    // @requirement SDKL-OBS-002

    /// <summary>What a span learns when its call finishes. Status and RequestId are null without a response, Error is null unless the call failed.</summary>
    public sealed class SpanResult
    {
        public SpanResult(int? status, string? requestId, int attempts, long durationMs, string? error)
        {
            Status = status;
            RequestId = requestId;
            Attempts = attempts;
            DurationMs = durationMs;
            Error = error;
        }

        public int? Status { get; }

        public string? RequestId { get; }

        public int Attempts { get; }

        public long DurationMs { get; }

        public string? Error { get; }
    }

    /// <summary>One traced call.</summary>
    public interface ISpan
    {
        /// <summary>Sent as the traceparent header when it is not null, e.g. an Activity's Id.</summary>
        string? Traceparent { get; }

        void End(SpanResult result);
    }

    /// <summary>Starts a span per call; adapts to OpenTelemetry, System.Diagnostics.ActivitySource (StartActivity) or a logger.</summary>
    public interface ITracer
    {
        ISpan StartSpan(string name, IReadOnlyDictionary<string, string> attributes);
    }

    /// <summary>The parts of a traceparent header.</summary>
    public sealed class Traceparent
    {
        public Traceparent(string traceId, string spanId, bool sampled)
        {
            TraceId = traceId;
            SpanId = spanId;
            Sampled = sampled;
        }

        public string TraceId { get; }

        public string SpanId { get; }

        public bool Sampled { get; }
    }

    /// <summary>The lifecycle events a call reports, trace context helpers and a logging listener.</summary>
    public static class Observe
    {
        public const string RequestStart = "request.start";
        public const string RequestRetry = "request.retry";
        public const string RequestEnd = "request.end";
        public const string RequestError = "request.error";

        private const int TraceIdLength = 32;
        private const int SpanIdLength = 16;
        private const int FlagsLength = 2;
        private const int SampledFlag = 1;
        private const int Parts = 4;

        private static readonly string[] RequestIdHeaders = { "x-request-id", "request-id", "x-amzn-requestid" };

        /// <summary>A random 32-hex-digit trace id that is not all zeros.</summary>
        public static string NewTraceId() => RandomHex(TraceIdLength);

        /// <summary>A random 16-hex-digit span id that is not all zeros.</summary>
        public static string NewSpanId() => RandomHex(SpanIdLength);

        /// <summary>"00-&lt;trace id&gt;-&lt;span id&gt;-&lt;flags&gt;"; the ids must be lower-case hex of the right length and not all zeros.</summary>
        public static string FormatTraceparent(string traceId, string spanId, bool sampled = true)
        {
            if (!IsId(traceId, TraceIdLength))
            {
                throw new SdkArgumentException("trace id must be 32 lower-case hex digits and not all zeros");
            }

            if (!IsId(spanId, SpanIdLength))
            {
                throw new SdkArgumentException("span id must be 16 lower-case hex digits and not all zeros");
            }

            return "00-" + traceId + "-" + spanId + (sampled ? "-01" : "-00");
        }

        /// <summary>A new sampled traceparent with random ids.</summary>
        public static string NewTraceparent() => FormatTraceparent(NewTraceId(), NewSpanId(), true);

        /// <summary>Reads a traceparent header; null when it is malformed (so a caller starts a new trace).</summary>
        public static Traceparent? ParseTraceparent(string value)
        {
            var parts = value.Trim().Split('-');
            if (parts.Length < Parts)
            {
                return null;
            }

            var version = parts[0];
            var flags = parts[3];
            if (version.Length != FlagsLength || !IsLowerHex(version) || version == "ff")
            {
                return null;
            }

            if (version == "00" && parts.Length != Parts)
            {
                return null;
            }

            if (!IsId(parts[1], TraceIdLength) || !IsId(parts[2], SpanIdLength) || flags.Length != FlagsLength || !IsLowerHex(flags))
            {
                return null;
            }

            var bits = int.Parse(flags, NumberStyles.AllowHexSpecifier, CultureInfo.InvariantCulture);
            return new Traceparent(parts[1], parts[2], (bits & SampledFlag) == SampledFlag);
        }

        /// <summary>A URL without its query string and fragment: both can carry credentials.</summary>
        public static string SafeUrl(string url)
        {
            var cut = url.IndexOfAny(new[] { '?', '#' });
            return cut < 0 ? url : url.Substring(0, cut);
        }

        /// <summary>A listener that writes every event to log(level, name, fields): "error" for request.error, "warn" for request.retry, else "info".</summary>
        public static EventListener LogListener(Action<string, string, Json> log) =>
            (name, fields) => log(name == RequestError ? "error" : name == RequestRetry ? "warn" : "info", name, fields);

        /// <summary>The request id a response carries: x-request-id, request-id or x-amzn-requestid (first found, any letter case); null without one.</summary>
        public static string? RequestIdOf(HttpResponse response)
        {
            foreach (var name in RequestIdHeaders)
            {
                var value = response.Header(name);
                if (!string.IsNullOrEmpty(value))
                {
                    return value;
                }
            }

            return null;
        }

        /// <summary>Starts observing one call: emits request.start and asks the tracer for a span.</summary>
        public static CallObserver Begin(IReadOnlyList<EventListener> listeners, IClock clock, ITracer? tracer, OperationInfo operation, HttpRequest first) =>
            new CallObserver(listeners, clock, tracer, operation, first);

        private static string RandomHex(int length)
        {
            var bytes = new byte[length / 2];
            using (var random = RandomNumberGenerator.Create())
            {
                random.GetBytes(bytes);
            }

            var text = string.Concat(bytes.Select(item => item.ToString("x2", CultureInfo.InvariantCulture)));
            return text.All(digit => digit == '0') ? text.Substring(0, length - 1) + "1" : text;
        }

        private static bool IsLowerHex(string text) => text.Length > 0 && text.All(digit => (digit >= '0' && digit <= '9') || (digit >= 'a' && digit <= 'f'));

        private static bool IsId(string value, int length) => value.Length == length && IsLowerHex(value) && value.Any(digit => digit != '0');
    }

    /// <summary>Reports the lifecycle of one call to the listeners and the tracer; neither can break the call.</summary>
    public sealed class CallObserver
    {
        private readonly IReadOnlyList<EventListener> _listeners;
        private readonly IClock _clock;
        private readonly OperationInfo _operation;
        private readonly long _startedAt;
        private readonly ISpan? _span;
        private readonly object _lock = new object();
        private int _attempts;
        private List<KeyValuePair<string, Json>> _previous = new List<KeyValuePair<string, Json>>();

        internal CallObserver(IReadOnlyList<EventListener> listeners, IClock clock, ITracer? tracer, OperationInfo operation, HttpRequest first)
        {
            _listeners = listeners;
            _clock = clock;
            _operation = operation;
            _startedAt = clock.Now();
            if (tracer != null)
            {
                try
                {
                    _span = tracer.StartSpan(
                        operation.Method + " " + operation.Path,
                        new Dictionary<string, string>
                        {
                            ["http.request.method"] = operation.Method,
                            ["url.full"] = Observe.SafeUrl(first.Url),
                            ["sdkloom.operation"] = operation.Name,
                            ["sdkloom.path"] = operation.Path,
                        });
                }
                catch (Exception error)
                {
                    Report("tracer.startSpan", error);
                }
            }

            string? parent = null;
            if (_span != null)
            {
                try
                {
                    parent = _span.Traceparent;
                }
                catch (Exception error)
                {
                    Report("tracer.traceparent", error);
                }
            }

            Request = parent == null || first.Header("traceparent") != null ? first : first.WithHeader("traceparent", parent);
            Events.Emit(listeners, Observe.RequestStart, Base(Request, 1));
        }

        /// <summary>The request, with a traceparent header when the tracer's span has one and the request has none.</summary>
        public HttpRequest Request { get; }

        /// <summary>Counts transport attempts; every attempt after the first reports request.retry.</summary>
        public Next Wrap(Next send) =>
            async current =>
            {
                int attempt;
                List<KeyValuePair<string, Json>> previous;
                lock (_lock)
                {
                    attempt = ++_attempts;
                    previous = _previous;
                    _previous = new List<KeyValuePair<string, Json>>();
                }

                if (attempt > 1)
                {
                    Events.Emit(_listeners, Observe.RequestRetry, Json.Object(Base(current, attempt).Fields.Concat(previous)));
                }

                try
                {
                    var response = await send(current).ConfigureAwait(false);
                    Remember("status", Json.Int(response.Status));
                    return response;
                }
                catch (Exception error)
                {
                    Remember("error", Json.Str(error.Message));
                    throw;
                }
            };

        /// <summary>The final response was a 2xx.</summary>
        public void Ok(HttpResponse response)
        {
            var requestId = Observe.RequestIdOf(response);
            var extra = new List<KeyValuePair<string, Json>> { Pair("status", Json.Int(response.Status)) };
            if (requestId != null)
            {
                extra.Add(Pair("requestId", Json.Str(requestId)));
            }

            Finish(Observe.RequestEnd, extra, new SpanResult(response.Status, requestId, Attempts(), _clock.Now() - _startedAt, null));
        }

        /// <summary>The call failed: an ApiException for a non-2xx response, or any exception thrown on the way.</summary>
        public void Fail(Exception error)
        {
            var api = error as ApiException;
            var extra = new List<KeyValuePair<string, Json>>();
            if (api != null)
            {
                extra.Add(Pair("status", Json.Int(api.Status)));
                if (api.RequestId != null)
                {
                    extra.Add(Pair("requestId", Json.Str(api.RequestId)));
                }
            }

            extra.Add(Pair("error", Json.Str(error.Message)));
            Finish(Observe.RequestError, extra, new SpanResult(api?.Status, api?.RequestId, Attempts(), _clock.Now() - _startedAt, error.Message));
        }

        private static KeyValuePair<string, Json> Pair(string name, Json value) => new KeyValuePair<string, Json>(name, value);

        private int Attempts()
        {
            lock (_lock)
            {
                return _attempts;
            }
        }

        private void Remember(string name, Json value)
        {
            lock (_lock)
            {
                _previous = new List<KeyValuePair<string, Json>> { Pair(name, value) };
            }
        }

        private Json Base(HttpRequest request, int attempt) =>
            Json.Object(
                ("operation", Json.Str(_operation.Name)),
                ("method", Json.Str(_operation.Method)),
                ("path", Json.Str(_operation.Path)),
                ("url", Json.Str(Observe.SafeUrl(request.Url))),
                ("attempt", Json.Int(attempt)));

        private void Finish(string name, List<KeyValuePair<string, Json>> extra, SpanResult result)
        {
            var fields = Base(Request, result.Attempts).Fields.Concat(extra).Concat(new[] { Pair("durationMs", Json.Int(result.DurationMs)) });
            Events.Emit(_listeners, name, Json.Object(fields));
            if (_span != null)
            {
                try
                {
                    _span.End(result);
                }
                catch (Exception error)
                {
                    Report("tracer.end", error);
                }
            }
        }

        private void Report(string eventName, Exception error) =>
            Events.Emit(_listeners, Events.ListenerError, Json.Object(("event", Json.Str(eventName)), ("error", Json.Str(error.Message))));
    }

    // @end
}
