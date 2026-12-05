// sdkloom C# kit: reading a stream of server-sent events.

using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.CompilerServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

namespace Sdkloom.Runtime
{
    // @block       sse.parse
    // @summary     Reads a text/event-stream response as it arrives as an IAsyncEnumerable: splits lines on CRLF, LF or CR (also across reads), collects event, data and id fields, dispatches on a blank line, drops an unfinished event at the end, and decodes each event's data (JSON for a typed stream, text for a string stream).
    // @versions    >=3
    // @source      [1] https://html.spec.whatwg.org/multipage/server-sent-events.html
    // @quote       [1] "Event streams in this format must always be encoded as UTF-8."
    // @quote       [1] "Once the end of the file is reached, any pending data must be discarded."
    // @quote       [1] "If value starts with a U+0020 SPACE"
    // @source      [2] https://learn.microsoft.com/en-us/dotnet/api/system.collections.generic.iasyncenumerable-1
    // @quote       [2] "Exposes an enumerator that provides asynchronous iteration over values of a specified type."
    // @retrieved   2026-12-06
    // @tests       tests/SseTests.cs
    // @requirement SDKL-SSE-001

    /// <summary>One server-sent event: its type ("message" unless the server named one), the last event ID and its data.</summary>
    public sealed class ServerSentEvent<T> : IEquatable<ServerSentEvent<T>>
    {
        public ServerSentEvent(string @event, string id, T data)
        {
            Event = @event;
            Id = id;
            Data = data;
        }

        public string Event { get; }

        public string Id { get; }

        public T Data { get; }

        public bool Equals(ServerSentEvent<T>? other) =>
            other != null && Event == other.Event && Id == other.Id && EqualityComparer<T>.Default.Equals(Data, other.Data);

        public override bool Equals(object? obj) => Equals(obj as ServerSentEvent<T>);

        public override int GetHashCode() => (Event, Id, Data).GetHashCode();

        public override string ToString() => $"ServerSentEvent {{ Event = {Event}, Id = {Id}, Data = {Data} }}";
    }

    /// <summary>Reads and writes event streams.</summary>
    public static class EventStreams
    {
        /// <summary>
        /// Events as they arrive. decode reads each event's JSON data; without it the data stays text (T is string).
        /// Leaving the loop early ends the request.
        /// </summary>
        public static async IAsyncEnumerable<ServerSentEvent<T>> Read<T>(HttpResponse response, Func<Json, string, T>? decode, [EnumeratorCancellation] CancellationToken cancellationToken = default)
        {
            using var body = response.OpenBody();
            var chunk = new byte[8192];
            var line = new MemoryStream();
            var crLast = false;
            var first = true;
            var type = "";
            StringBuilder? data = null;
            var lastId = "";
            for (;;)
            {
                cancellationToken.ThrowIfCancellationRequested();
                var count = await body.ReadAsync(chunk, 0, chunk.Length, cancellationToken).ConfigureAwait(false);
                if (count == 0)
                {
                    yield break;
                }

                for (var index = 0; index < count; index++)
                {
                    var value = chunk[index];
                    if (crLast)
                    {
                        crLast = false;
                        if (value == (byte)'\n')
                        {
                            continue;
                        }
                    }

                    if (value != (byte)'\r' && value != (byte)'\n')
                    {
                        line.WriteByte(value);
                        continue;
                    }

                    crLast = value == (byte)'\r';
                    var bytes = line.ToArray();
                    line.SetLength(0);
                    var skip = first && bytes.Length >= 3 && bytes[0] == 0xEF && bytes[1] == 0xBB && bytes[2] == 0xBF ? 3 : 0;
                    first = false;
                    var text = Encoding.UTF8.GetString(bytes, skip, bytes.Length - skip);
                    if (text.Length == 0)
                    {
                        if (data == null)
                        {
                            type = "";
                            continue;
                        }

                        var content = data.ToString();
                        content = content.EndsWith("\n", StringComparison.Ordinal) ? content.Substring(0, content.Length - 1) : content;
                        var name = type.Length == 0 ? "message" : type;
                        type = "";
                        data = null;
                        yield return new ServerSentEvent<T>(name, lastId, ReadData(content, decode));
                        continue;
                    }

                    if (text[0] == ':')
                    {
                        continue;
                    }

                    var colon = text.IndexOf(':');
                    var field = colon < 0 ? text : text.Substring(0, colon);
                    var fieldValue = colon < 0 ? "" : text.Substring(colon + 1);
                    if (fieldValue.StartsWith(" ", StringComparison.Ordinal))
                    {
                        fieldValue = fieldValue.Substring(1);
                    }

                    if (field == "event")
                    {
                        type = fieldValue;
                    }
                    else if (field == "data")
                    {
                        data = (data ?? new StringBuilder()).Append(fieldValue).Append('\n');
                    }
                    else if (field == "id" && fieldValue.IndexOf('\0') < 0)
                    {
                        lastId = fieldValue;
                    }
                }
            }
        }

        private static T ReadData<T>(string data, Func<Json, string, T>? decode)
        {
            if (decode == null)
            {
                return (T)(object)data;
            }

            Json value;
            try
            {
                value = Json.Parse(data);
            }
            catch (SdkException error) when (!(error is DecodeException))
            {
                throw new DecodeException("$", "the event data is not JSON: " + error.Message);
            }

            return decode(value, "$");
        }

        /// <summary>Writes events in the event-stream format (mocks and tests); each data is already text (JSON for a typed stream).</summary>
        public static string Encode(IEnumerable<ServerSentEvent<string>> events)
        {
            var output = new StringBuilder();
            foreach (var item in events)
            {
                if (item.Event != "message" && item.Event.Length > 0)
                {
                    output.Append("event: ").Append(item.Event).Append('\n');
                }

                if (item.Id.Length > 0)
                {
                    output.Append("id: ").Append(item.Id).Append('\n');
                }

                foreach (var part in item.Data.Replace("\r\n", "\n").Replace('\r', '\n').Split('\n'))
                {
                    output.Append("data: ").Append(part).Append('\n');
                }

                output.Append('\n');
            }

            return output.ToString();
        }
    }

    // @end
}
