// sdkloom C# kit: test helpers shipped inside every generated SDK.

using System;
using System.Collections.Generic;
using System.Linq;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

namespace Sdkloom.Runtime
{
    // @block       testing.mock_transport
    // @summary     A transport for tests: answers requests from routes registered by method and path template, records every call (a streamed body is read into Body, so tests can check it) and fails requests no route answers.
    // @versions    >=3
    // @source      [1] https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/statements/lock
    // @quote       [1] "The lock statement acquires the mutual-exclusion lock for a given object, executes a statement block, and then releases the lock."
    // @retrieved   2026-12-05
    // @tests       tests/TestingTests.cs
    // @requirement SDKL-MOCK-001

    /// <summary>Answers requests from routes; routes added later take priority. Thread-safe.</summary>
    public sealed class MockTransport : ITransport
    {
        private readonly object _gate = new object();
        private readonly List<Route> _routes = new List<Route>();
        private readonly List<HttpRequest> _calls = new List<HttpRequest>();

        /// <summary>Registers a route; a null predicate answers every matching request.</summary>
        public MockRoute Route(string method, string template, Func<HttpRequest, bool>? predicate = null)
        {
            var route = new Route(method, template, predicate);
            lock (_gate)
            {
                _routes.Add(route);
            }

            return new MockRoute(this, route);
        }

        /// <summary>Every request sent.</summary>
        public IReadOnlyList<HttpRequest> Calls()
        {
            lock (_gate)
            {
                return _calls.ToArray();
            }
        }

        public Task<HttpResponse> Send(HttpRequest sent, SendOptions options)
        {
            // A test reads what was sent: a streamed body is read whole here, the only place the kit does that.
            var request = sent.BodyStream == null ? sent : sent.WithBody(BodyStreams.ReadAll(sent.BodyStream));
            var path = PathOf(request.Url);
            lock (_gate)
            {
                _calls.Add(request);
                // Routes added later take priority, and a route with answers beats one without.
                var matching = _routes.AsEnumerable().Reverse().Where(candidate => candidate.Method == request.Method && Matches(candidate.Template, path) && (candidate.Predicate == null || candidate.Predicate(request))).ToList();
                var route = matching.FirstOrDefault(candidate => candidate.Answers.Count > 0) ?? matching.FirstOrDefault()
                    ?? throw new SdkException("no mock for " + request.Method + " " + path);
                route.Calls.Add(request);
                if (route.Answers.Count == 0)
                {
                    throw new SdkException("mock for " + route.Method + " " + route.Template + " has no answer");
                }

                var answer = route.Answers[Math.Min(route.Calls.Count - 1, route.Answers.Count - 1)];
                return answer.Error != null ? Task.FromException<HttpResponse>(answer.Error) : Task.FromResult(answer.Response!);
            }
        }

        internal void Change(Action change)
        {
            lock (_gate)
            {
                change();
            }
        }

        internal T Read<T>(Func<T> read)
        {
            lock (_gate)
            {
                return read();
            }
        }

        private static string PathOf(string url)
        {
            var scheme = url.IndexOf("://", StringComparison.Ordinal);
            var rest = scheme < 0 ? url : url.Substring(scheme + 3);
            var slash = rest.IndexOf('/');
            var path = slash < 0 ? "/" : rest.Substring(slash);
            var query = path.IndexOf('?');
            return query < 0 ? path : path.Substring(0, query);
        }

        private static bool Matches(string template, string path) => Matches(template.Split('/'), 0, path.Split('/'), 0);

        /// <summary>{name} matches one non-empty segment, {+name} one or more.</summary>
        private static bool Matches(string[] wanted, int at, string[] actual, int from)
        {
            if (at == wanted.Length)
            {
                return from == actual.Length;
            }

            var want = wanted[at];
            var placeholder = want.StartsWith("{", StringComparison.Ordinal) && want.EndsWith("}", StringComparison.Ordinal);
            if (placeholder && want.StartsWith("{+", StringComparison.Ordinal))
            {
                for (var taken = 1; from + taken <= actual.Length; taken++)
                {
                    if (Matches(wanted, at + 1, actual, from + taken))
                    {
                        return true;
                    }
                }

                return false;
            }

            return from < actual.Length && ((placeholder && actual[from].Length > 0) || want == actual[from]) && Matches(wanted, at + 1, actual, from + 1);
        }
    }

    internal sealed class Answer
    {
        public Answer(HttpResponse? response, Exception? error)
        {
            Response = response;
            Error = error;
        }

        public HttpResponse? Response { get; }

        public Exception? Error { get; }
    }

    internal sealed class Route
    {
        public Route(string method, string template, Func<HttpRequest, bool>? predicate)
        {
            Method = method;
            Template = template;
            Predicate = predicate;
        }

        public string Method { get; }

        public string Template { get; }

        public Func<HttpRequest, bool>? Predicate { get; }

        public List<Answer> Answers { get; } = new List<Answer>();

        public List<HttpRequest> Calls { get; } = new List<HttpRequest>();
    }

    /// <summary>A route of a MockTransport.</summary>
    public sealed class MockRoute
    {
        private readonly MockTransport _transport;
        private readonly Route _route;

        internal MockRoute(MockTransport transport, Route route)
        {
            _transport = transport;
            _route = route;
        }

        /// <summary>Adds an answer with a raw body; answers are used in order and the last one repeats.</summary>
        public MockRoute Reply(int status, byte[]? body = null, IReadOnlyList<KeyValuePair<string, string>>? headers = null)
        {
            _transport.Change(() => _route.Answers.Add(new Answer(new HttpResponse(status, headers, body), null)));
            return this;
        }

        /// <summary>Adds an answer with a JSON body.</summary>
        public MockRoute ReplyJson(int status, Json value) =>
            Reply(status, Encoding.UTF8.GetBytes(value.ToJsonString()), new[] { new KeyValuePair<string, string>("content-type", "application/json") });

        /// <summary>Makes the call fail without a response.</summary>
        public MockRoute ReplyError(Exception error)
        {
            _transport.Change(() => _route.Answers.Add(new Answer(null, error)));
            return this;
        }

        /// <summary>The requests this route answered.</summary>
        public IReadOnlyList<HttpRequest> Calls() => _transport.Read(() => _route.Calls.ToArray());

        internal MockRoute Narrow(Func<HttpRequest, bool> predicate) => _transport.Route(_route.Method, _route.Template, predicate);
    }

    // @end

    // @block       testing.operation_mock
    // @summary     A typed mock for one operation: Returns() turns values into their wire form and checks them against the response type, Fails() and Raises() simulate errors, Calls() records requests.
    // @versions    >=3
    // @source      [1] https://learn.microsoft.com/en-us/dotnet/csharp/fundamentals/types/generics
    // @quote       [1] "Generics let you write code that works with any type while keeping full type safety."
    // @retrieved   2026-12-05
    // @tests       tests/TestingTests.cs
    // @requirement SDKL-MOCK-002

    /// <summary>Mocks one operation whose result is T.</summary>
    public sealed class OperationMock<T>
    {
        private readonly MockRoute _route;
        private readonly Func<Json, string, T>? _decode;
        private readonly Func<T, Json>? _encode;

        /// <summary>Used by generated mocks: decode checks values given to Returns(), encode writes them (with a union tag, say).</summary>
        public OperationMock(string name, MockRoute route, Func<Json, string, T>? decode, Func<T, Json>? encode)
        {
            Name = name;
            _route = route;
            _decode = decode;
            _encode = encode;
        }

        public string Name { get; }

        /// <summary>Answers with a success; the value is checked against the operation's response type first.</summary>
        public OperationMock<T> Returns(T value)
        {
            if (_encode == null)
            {
                _route.Reply(200);
                return this;
            }

            var wire = _encode(value);
            try
            {
                _decode?.Invoke(wire, "$");
            }
            catch (DecodeException error)
            {
                throw new InvalidOperationException(Name + " mock: " + error.Message, error);
            }

            _route.ReplyJson(200, wire);
            return this;
        }

        /// <summary>Answers a text result (text/plain, text/csv, application/xml) with this text.</summary>
        public OperationMock<T> ReturnsText(string text)
        {
            _route.Reply(200, Encoding.UTF8.GetBytes(text), new[] { new KeyValuePair<string, string>("content-type", "text/plain; charset=utf-8") });
            return this;
        }

        /// <summary>
        /// Answers an event stream with these events. Each data is checked and written as JSON; a stream without a decoder
        /// (string data) writes the text as it is.
        /// </summary>
        public OperationMock<T> Emits(params ServerSentEvent<T>[] events)
        {
            var written = new List<ServerSentEvent<string>>();
            foreach (var item in events)
            {
                var wire = _encode == null ? Json.Null : _encode(item.Data);
                string data;
                if (_decode == null && wire.AsString() != null)
                {
                    data = wire.AsString()!;
                }
                else
                {
                    try
                    {
                        _decode?.Invoke(wire, "$");
                    }
                    catch (DecodeException error)
                    {
                        throw new InvalidOperationException(Name + " mock: " + error.Message, error);
                    }

                    data = wire.ToJsonString();
                }

                written.Add(new ServerSentEvent<string>(item.Event, item.Id, data));
            }

            _route.Reply(200, Encoding.UTF8.GetBytes(EventStreams.Encode(written)), new[] { new KeyValuePair<string, string>("content-type", "text/event-stream") });
            return this;
        }

        /// <summary>Answers with raw bytes, for operations that return bytes.</summary>
        public OperationMock<T> ReturnsBytes(byte[] body)
        {
            _route.Reply(200, body);
            return this;
        }

        /// <summary>Answers with an empty success, for operations without a result.</summary>
        public OperationMock<T> ReturnsNothing()
        {
            _route.Reply(200);
            return this;
        }

        /// <summary>Answers with an HTTP error status and an optional JSON body.</summary>
        public OperationMock<T> Fails(int status, Json? body = null)
        {
            if (body == null)
            {
                _route.Reply(status);
            }
            else
            {
                _route.ReplyJson(status, body);
            }

            return this;
        }

        /// <summary>Makes the call fail without a response, e.g. a network error.</summary>
        public OperationMock<T> Raises(Exception error)
        {
            _route.ReplyError(error);
            return this;
        }

        /// <summary>Reads naturally between answers: mock.GetPayment.Fails(503).Then().Returns(value).</summary>
        public OperationMock<T> Then() => this;

        /// <summary>A mock for the same operation that only answers requests matching predicate.</summary>
        public OperationMock<T> When(Func<HttpRequest, bool> predicate) => new OperationMock<T>(Name, _route.Narrow(predicate), _decode, _encode);

        /// <summary>The requests this operation received.</summary>
        public IReadOnlyList<HttpRequest> Calls() => _route.Calls();
    }

    // @end

    // @block       testing.fake_clock
    // @summary     A clock for tests that moves only when slept or advanced, so retries and expiries run instantly.
    // @versions    >=3
    // @source      [1] https://learn.microsoft.com/en-us/dotnet/api/system.threading.interlocked
    // @quote       [1] "Provides atomic operations for variables that are shared by multiple threads."
    // @retrieved   2026-12-05
    // @tests       tests/TestingTests.cs
    // @requirement SDKL-MOCK-002

    /// <summary>Moves only when slept or advanced. Thread-safe.</summary>
    public sealed class FakeClock : IClock, IWallClock
    {
        private long _now;

        public FakeClock(long start = 0)
        {
            _now = start;
        }

        /// <summary>The wall time at Now() == 0, for a Retry-After given as an HTTP-date; the Unix epoch unless set.</summary>
        public DateTimeOffset UtcStart { get; set; } = DateTimeOffset.FromUnixTimeSeconds(0);

        public long Now() => Interlocked.Read(ref _now);

        public DateTimeOffset UtcNow() => UtcStart.AddMilliseconds(Now());

        public Task Sleep(long ms, CancellationToken cancellationToken = default)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Advance(ms);
            return Task.CompletedTask;
        }

        public void Advance(long ms) => Interlocked.Add(ref _now, ms);
    }

    /// <summary>One event a mock client recorded.</summary>
    public sealed class RecordedEvent
    {
        public RecordedEvent(string name, Json fields)
        {
            Name = name;
            Fields = fields;
        }

        public string Name { get; }

        public Json Fields { get; }
    }

    // @end
}
