// sdkloom C# kit: the capabilities a middleware receives as ctx.

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;

namespace Sdkloom.Runtime
{
    // @block       context.create
    // @summary     The capabilities a middleware gets through ctx: a clock, thread-safe per-client state with expiry, and events whose listeners can never break a call.
    // @versions    >=3
    // @source      [1] https://learn.microsoft.com/en-us/dotnet/api/system.diagnostics.stopwatch
    // @quote       [1] "Provides a set of methods and properties that you can use to accurately measure elapsed time."
    // @source      [2] https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/statements/lock
    // @quote       [2] "The lock statement acquires the mutual-exclusion lock for a given object, executes a statement block, and then releases the lock."
    // @retrieved   2026-12-05
    // @tests       tests/ClientTests.cs
    // @requirement SDKL-PIPE-002
    // @requirement SDKL-CALL-001

    /// <summary>Time in milliseconds and a way to wait; tests use FakeClock.</summary>
    public interface IClock
    {
        long Now();

        Task Sleep(long ms, CancellationToken cancellationToken = default);
    }

    /// <summary>Milliseconds on a monotonic clock.</summary>
    public sealed class SystemClock : IClock, IWallClock
    {
        private readonly Stopwatch _watch = Stopwatch.StartNew();

        public long Now() => _watch.ElapsedMilliseconds;

        /// <summary>The system's UTC time, for a Retry-After given as an HTTP-date.</summary>
        public DateTimeOffset UtcNow() => DateTimeOffset.UtcNow;

        /// <summary>Waits ms milliseconds; Task.Delay takes at most int.MaxValue, so a longer wait waits until cancelled.</summary>
        public Task Sleep(long ms, CancellationToken cancellationToken = default) =>
            ms >= int.MaxValue ? Task.Delay(Timeout.Infinite, cancellationToken) : Task.Delay(TimeSpan.FromMilliseconds(Math.Max(0, ms)), cancellationToken);
    }

    /// <summary>Per-client storage shared by all calls, e.g. for a cached token. Thread-safe.</summary>
    public sealed class State
    {
        private readonly IClock _clock;
        private readonly object _gate = new object();
        private readonly Dictionary<string, (Json Value, long? Expires)> _entries = new Dictionary<string, (Json, long?)>();

        public State(IClock clock)
        {
            _clock = clock;
        }

        /// <summary>The value, or null when it is absent or expired.</summary>
        public Json Get(string key)
        {
            lock (_gate)
            {
                return Live(key, out var value) ? value : Json.Null;
            }
        }

        public void Set(string key, Json value, long? ttlMs = null)
        {
            lock (_gate)
            {
                Write(key, value, ttlMs);
            }
        }

        /// <summary>Stores the value only when the key is absent or expired, atomically; true when it stored it.</summary>
        public bool SetIfAbsent(string key, Json value, long? ttlMs = null)
        {
            lock (_gate)
            {
                if (Live(key, out _))
                {
                    return false;
                }

                Write(key, value, ttlMs);
                return true;
            }
        }

        public void Delete(string key)
        {
            lock (_gate)
            {
                _entries.Remove(key);
            }
        }

        /// <summary>Removes the value only when it is still the text expected, atomically.</summary>
        public void DeleteIf(string key, string expected)
        {
            lock (_gate)
            {
                if (Live(key, out var value) && value.AsString() == expected)
                {
                    _entries.Remove(key);
                }
            }
        }

        // Callers hold _gate. An expired entry is removed and counts as absent.
        private bool Live(string key, out Json value)
        {
            if (!_entries.TryGetValue(key, out var entry))
            {
                value = Json.Null;
                return false;
            }

            if (entry.Expires.HasValue && _clock.Now() >= entry.Expires.Value)
            {
                _entries.Remove(key);
                value = Json.Null;
                return false;
            }

            value = entry.Value;
            return true;
        }

        private void Write(string key, Json value, long? ttlMs) =>
            _entries[key] = (value, ttlMs.HasValue ? _clock.Now() + ttlMs.Value : (long?)null);
    }

    /// <summary>Receives every event a middleware emits.</summary>
    public delegate void EventListener(string name, Json fields);

    /// <summary>Delivers events; a listener that throws is reported as sdkloom.listener_error, never propagated.</summary>
    public static class Events
    {
        public const string ListenerError = "sdkloom.listener_error";

        public static void Emit(IReadOnlyList<EventListener> listeners, string name, Json fields) => Deliver(listeners, name, fields, -1);

        /// <summary>The listeners of a client's options: each handler combined into one OnEvent delegate (+=) is a listener of its own, so one that throws never stops the others; then the list.</summary>
        public static IReadOnlyList<EventListener> Combine(EventListener? one, IReadOnlyList<EventListener>? more)
        {
            var listeners = new List<EventListener>();
            if (one != null)
            {
                listeners.AddRange(one.GetInvocationList().Cast<EventListener>());
            }

            if (more != null)
            {
                listeners.AddRange(more);
            }

            return listeners;
        }

        private static void Deliver(IReadOnlyList<EventListener> listeners, string name, Json fields, int skip)
        {
            var failures = new List<(int Index, string Message)>();
            for (var index = 0; index < listeners.Count; index++)
            {
                if (index == skip)
                {
                    continue;
                }

                try
                {
                    listeners[index](name, fields);
                }
                catch (Exception error)
                {
                    failures.Add((index, error.Message));
                }
            }

            if (name == ListenerError)
            {
                return;
            }

            foreach (var (index, message) in failures)
            {
                Deliver(listeners, ListenerError, Json.Object(("event", Json.Str(name)), ("error", Json.Str(message))), index);
            }
        }
    }

    /// <summary>Names the operation being called.</summary>
    public sealed class OperationInfo
    {
        public OperationInfo(string name, string method, string path)
        {
            Name = name;
            Method = method;
            Path = path;
        }

        public string Name { get; }

        public string Method { get; }

        public string Path { get; }
    }

    /// <summary>Which generated SDK a middleware runs in, e.g. for a User-Agent such as "acme-csharp/1.2.0".</summary>
    public sealed class SdkInfo
    {
        public SdkInfo(string name, string version, string language)
        {
            Name = name;
            Version = version;
            Language = language;
        }

        public string Name { get; }

        public string Version { get; }

        public string Language { get; }
    }

    /// <summary>What a middleware gets as ctx.</summary>
    public sealed class Context
    {
        private readonly IReadOnlyList<KeyValuePair<string, Json>> _config;
        private readonly Func<HttpRequest, Task<HttpResponse>> _send;

        public Context(IReadOnlyList<KeyValuePair<string, Json>> config, OperationInfo operation, IClock clock, State state, SdkInfo sdk, IReadOnlyList<EventListener> listeners, Func<HttpRequest, Task<HttpResponse>> send, CancellationToken cancellationToken, long? timeoutMs = null)
        {
            _config = config;
            Operation = operation;
            Clock = clock;
            State = state;
            Sdk = sdk;
            Listeners = listeners;
            _send = send;
            CancellationToken = cancellationToken;
            TimeoutMs = timeoutMs;
        }

        public OperationInfo Operation { get; }

        public IClock Clock { get; }

        public State State { get; }

        public SdkInfo Sdk { get; }

        public IReadOnlyList<EventListener> Listeners { get; }

        /// <summary>Cancels the call; Sleep and Send observe it.</summary>
        public CancellationToken CancellationToken { get; }

        /// <summary>The call's timeout in milliseconds, per attempt; null when there is none.</summary>
        public long? TimeoutMs { get; }

        /// <summary>A config value; null when the field is not set.</summary>
        public Json Config(string name) => _config.Where(entry => entry.Key == name).Select(entry => entry.Value).LastOrDefault() ?? Json.Null;

        public void Emit(string name, Json fields) => Events.Emit(Listeners, name, fields);

        /// <summary>Waits on the clock, observing the call's cancellation.</summary>
        public Task Sleep(long ms) => Clock.Sleep(ms, CancellationToken);

        /// <summary>Sends a request through the transport, without the middleware chain (e.g. to fetch a token).</summary>
        public Task<HttpResponse> Send(HttpRequest request) => _send(request);

        public HttpRequest Request(string method, string url) => new HttpRequest(method, url);

        public Context WithConfig(IReadOnlyList<KeyValuePair<string, Json>> config) => new Context(config, Operation, Clock, State, Sdk, Listeners, _send, CancellationToken, TimeoutMs);

        /// <summary>The operation, not the configuration: it holds secrets such as API keys.</summary>
        public override string ToString() => "Context { Operation = " + Operation.Name + ", Config = " + Redaction.Redacted + " }";
    }

    // @end
}
