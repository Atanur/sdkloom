// @requirement SDKL-SSE-001
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

namespace Sdkloom.Runtime.Tests
{
    public static class SseTests
    {
        /// <summary>Hands over the given parts one read at a time, like a network stream, then fails or ends.</summary>
        private sealed class Pieces : Stream
        {
            private Queue<byte[]> _parts;
            private readonly bool _fail;

            public Pieces(bool fail, params byte[][] parts)
            {
                _parts = new Queue<byte[]>(parts);
                _fail = fail;
            }

            public override bool CanRead => true;

            public override bool CanSeek => false;

            public override bool CanWrite => false;

            public override long Length => throw new NotSupportedException();

            public override long Position { get => throw new NotSupportedException(); set => throw new NotSupportedException(); }

            public override int Read(byte[] buffer, int offset, int count)
            {
                if (_parts.Count == 0)
                {
                    return _fail ? throw new TransportException("network", null) : 0;
                }

                var part = _parts.Dequeue();
                var taken = Math.Min(count, part.Length);
                Array.Copy(part, 0, buffer, offset, taken);
                if (taken < part.Length)
                {
                    _parts = new Queue<byte[]>(new[] { part.Skip(taken).ToArray() }.Concat(_parts));
                }

                return taken;
            }

            public override void Flush()
            {
            }

            public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();

            public override void SetLength(long value) => throw new NotSupportedException();

            public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();
        }

        private static HttpResponse Streamed(bool fail, params string[] parts) =>
            new HttpResponse(200, null, null, new Pieces(fail, parts.Select(part => Encoding.UTF8.GetBytes(part)).ToArray()));

        private static async Task<List<ServerSentEvent<T>>> All<T>(IAsyncEnumerable<ServerSentEvent<T>> events)
        {
            var found = new List<ServerSentEvent<T>>();
            await foreach (var item in events.ConfigureAwait(false))
            {
                found.Add(item);
            }

            return found;
        }

        private static ServerSentEvent<string> Event(string type, string id, string data) => new ServerSentEvent<string>(type, id, data);

        public static async Task ParsesTypesMultiLineDataIdsCommentsAndEveryLineEnding()
        {
            var stream = "\uFEFF: comment\r\nevent: created\r\ndata: {\"a\":1}\r\nid: 7\r\n\r\ndata:first\ndata: second\n\nretry: 10\rdata:  spaced\r\r";
            var found = await All(EventStreams.Read<string>(Streamed(false, stream), null)).ConfigureAwait(false);
            Check.True(found.SequenceEqual(new[] { Event("created", "7", "{\"a\":1}"), Event("message", "7", "first\nsecond"), Event("message", "7", " spaced") }), string.Join(" | ", found));
        }

        public static async Task SplitsAcrossReadsAndDropsAnUnfinishedEvent()
        {
            var euro = Encoding.UTF8.GetBytes("data: €\r\n\r\n");
            var response = new HttpResponse(200, null, null, new Pieces(false, euro.Take(7).ToArray(), euro.Skip(7).Take(3).ToArray(), euro.Skip(10).ToArray(), Encoding.UTF8.GetBytes("data: dropped\n")));
            var found = await All(EventStreams.Read<string>(response, null)).ConfigureAwait(false);
            Check.True(found.SequenceEqual(new[] { Event("message", "", "€") }), string.Join(" | ", found));
            var empty = await All(EventStreams.Read<string>(Streamed(false, "event: ping\n\ndata\n\nid\ndata: x\n\n"), null)).ConfigureAwait(false);
            Check.True(empty.SequenceEqual(new[] { Event("message", "", ""), Event("message", "", "x") }), string.Join(" | ", empty));
        }

        public static async Task YieldsAnEventBeforeTheStreamEndsAndReportsReadErrors()
        {
            var events = EventStreams.Read<string>(Streamed(true, "data: one\n\n"), null).GetAsyncEnumerator();
            Check.True(await events.MoveNextAsync().ConfigureAwait(false), "first event");
            Check.Equal("one", events.Current.Data);
            await Check.ThrowsAsync<TransportException>(async () => await events.MoveNextAsync().ConfigureAwait(false)).ConfigureAwait(false);
        }

        public static async Task DecodesJsonDataAndFailsOnDataThatIsNotJson()
        {
            Func<Json, string, long> amount = (value, path) => Decode.Integer(value.Get("n") ?? Json.Null, path + ".n") * 10;
            var typed = await All(EventStreams.Read(new HttpResponse(200, null, Encoding.UTF8.GetBytes("data: {\"n\": 2}\n\n")), amount)).ConfigureAwait(false);
            Check.True(typed.SequenceEqual(new[] { new ServerSentEvent<long>("message", "", 20) }), string.Join(" | ", typed));
            var broken = await Check.ThrowsAsync<DecodeException>(() => All(EventStreams.Read(new HttpResponse(200, null, Encoding.UTF8.GetBytes("data: {nope\n\n")), amount))).ConfigureAwait(false);
            Check.True(broken.Message.StartsWith("$: the event data is not JSON", StringComparison.Ordinal), broken.Message);
        }

        public static async Task EncodeWritesWhatTheParserReadsBack()
        {
            var text = EventStreams.Encode(new[] { Event("created", "1", "{\"note\":\"two\\nlines\"}"), Event("message", "", "first line\nsecond line") });
            var found = await All(EventStreams.Read<string>(new HttpResponse(200, null, Encoding.UTF8.GetBytes(text)), null)).ConfigureAwait(false);
            Check.True(found.SequenceEqual(new[] { Event("created", "1", "{\"note\":\"two\\nlines\"}"), Event("message", "1", "first line\nsecond line") }), string.Join(" | ", found));
        }
    }
}
