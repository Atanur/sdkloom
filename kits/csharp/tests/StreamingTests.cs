// SDKL-HTTP-014: a stream request body is sent as it is read and a stream result is handed over as it arrives.

using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

namespace Sdkloom.Runtime.Tests
{
    public static class StreamingTests
    {
        private const int Chunk = 64 * 1024;
        private const long Large = 64L * 1024 * 1024;
        private const int WaitMs = 10000;
        private static readonly KeyValuePair<string, Json>[] None = new KeyValuePair<string, Json>[0];

        private static ClientRuntime Runtime(string url) =>
            new ClientRuntime(url, new HttpClientTransport(), new FakeClock(), new MiddlewareEntry[0], new Dictionary<string, MiddlewareEntry>(), new MiddlewareEntry[0], new EventListener[0], 60000, new SdkInfo("things", "1.0.0", "csharp"));

        private static OperationSpec Op(string method, BodyKind? body, BodyKind? result) =>
            new OperationSpec("op", method, "/op", body, result, new Dictionary<int, ErrorFactory>(), new string[0]);

        private static byte At(long index) => (byte)(index % 251);

        /// <summary>The sum of the bytes of the generated payload of this length.</summary>
        private static long SumOf(long length)
        {
            long sum = 0;
            for (long index = 0; index < length; index++)
            {
                sum += At(index);
            }

            return sum;
        }

        private static string ReadLine(Stream stream)
        {
            var line = new StringBuilder();
            for (var next = stream.ReadByte(); next >= 0 && next != '\n'; next = stream.ReadByte())
            {
                if (next != '\r')
                {
                    line.Append((char)next);
                }
            }

            return line.ToString();
        }

        private static List<string> ReadHead(Stream stream)
        {
            var lines = new List<string>();
            for (var line = ReadLine(stream); line.Length > 0; line = ReadLine(stream))
            {
                lines.Add(line.ToLowerInvariant());
            }

            return lines;
        }

        private static void ReadExactly(Stream stream, byte[] buffer, int count)
        {
            var read = 0;
            while (read < count)
            {
                var n = stream.Read(buffer, read, count - read);
                if (n == 0)
                {
                    throw new EndOfStreamException();
                }

                read += n;
            }
        }

        /// <summary>A small chunked body, read whole (sizes in hex, each chunk followed by CRLF, until a size of 0).</summary>
        private static byte[] ReadChunked(Stream stream)
        {
            var body = new MemoryStream();
            for (var size = Convert.ToInt32(ReadLine(stream).Split(';')[0], 16); size > 0; size = Convert.ToInt32(ReadLine(stream).Split(';')[0], 16))
            {
                var chunk = new byte[size];
                ReadExactly(stream, chunk, size);
                body.Write(chunk, 0, size);
                ReadLine(stream);
            }

            ReadLine(stream);
            return body.ToArray();
        }

        private static (string Url, TcpListener Listener) Listen()
        {
            var listener = new TcpListener(IPAddress.Loopback, 0);
            listener.Start();
            return ("http://127.0.0.1:" + ((IPEndPoint)listener.LocalEndpoint).Port, listener);
        }

        /// <summary>
        /// A body generated as it is read, never held whole: after the first chunk it waits until the server says it got
        /// that chunk, which only happens when the transport sends the body while reading it.
        /// </summary>
        private sealed class GeneratedBody : Stream
        {
            private readonly long _total;
            private readonly Task _received;
            private long _position;

            public GeneratedBody(long total, Task received)
            {
                _total = total;
                _received = received;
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

            public override int Read(byte[] buffer, int offset, int count) => ReadAsync(buffer, offset, count, CancellationToken.None).GetAwaiter().GetResult();

            public override async Task<int> ReadAsync(byte[] buffer, int offset, int count, CancellationToken cancellationToken)
            {
                if (_position >= Chunk && !_received.IsCompleted && await Task.WhenAny(_received, Task.Delay(WaitMs)).ConfigureAwait(false) != _received)
                {
                    throw new InvalidOperationException("the server got nothing before the body was read past its first chunk: the body was collected before sending");
                }

                var count2 = (int)Math.Min(Math.Min(count, Chunk), _total - _position);
                for (var index = 0; index < count2; index++)
                {
                    buffer[offset + index] = At(_position + index);
                }

                _position += count2;
                return count2;
            }

            public override void Flush()
            {
            }

            public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();

            public override void SetLength(long value) => throw new NotSupportedException();

            public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();
        }

        public static async Task ALargeStreamBodyIsSentChunkedAsItIsRead()
        {
            var (url, listener) = Listen();
            var firstChunk = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
            var server = Task.Run(() =>
            {
                using var client = listener.AcceptTcpClient();
                var stream = new BufferedStream(client.GetStream());
                var head = ReadHead(stream);
                long count = 0;
                long sum = 0;
                var buffer = new byte[Chunk];
                for (var size = Convert.ToInt32(ReadLine(stream).Split(';')[0], 16); size > 0; size = Convert.ToInt32(ReadLine(stream).Split(';')[0], 16))
                {
                    var left = size;
                    while (left > 0)
                    {
                        var piece = Math.Min(left, buffer.Length);
                        ReadExactly(stream, buffer, piece);
                        for (var index = 0; index < piece; index++)
                        {
                            sum += buffer[index];
                        }

                        count += piece;
                        left -= piece;
                        firstChunk.TrySetResult(true);
                    }

                    ReadLine(stream);
                }

                ReadLine(stream);
                var answer = Encoding.ASCII.GetBytes("HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
                stream.Write(answer, 0, answer.Length);
                stream.Flush();
                listener.Stop();
                return (head, count, sum);
            });

            var response = await Call.Send(Runtime(url), Op("POST", BodyKind.Stream, null), new CallArgs(None, None, None, null, new GeneratedBody(Large, firstChunk.Task)), null, CancellationToken.None).ConfigureAwait(false);

            var (received, total, checksum) = await server.ConfigureAwait(false);
            Check.Equal(200, response.Status);
            Check.True(received.Contains("transfer-encoding: chunked"), string.Join("|", received));
            Check.True(!received.Any(line => line.StartsWith("content-length:", StringComparison.Ordinal)), string.Join("|", received));
            Check.True(received.Contains("content-type: application/octet-stream"), string.Join("|", received));
            Check.Equal(Large, total);
            Check.Equal(SumOf(Large), checksum);
        }

        public static async Task ALargeStreamResultIsHandedOverAsItArrives()
        {
            var (url, listener) = Listen();
            var firstChunk = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
            var server = Task.Run(async () =>
            {
                using var client = await listener.AcceptTcpClientAsync().ConfigureAwait(false);
                var stream = client.GetStream();
                var head = ReadHead(new BufferedStream(stream, 1));
                var start = Encoding.ASCII.GetBytes("HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nConnection: close\r\n\r\n");
                await stream.WriteAsync(start, 0, start.Length).ConfigureAwait(false);
                var buffer = new byte[Chunk];
                var waited = false;
                for (long position = 0; position < Large; position += Chunk)
                {
                    if (position == Chunk)
                    {
                        // The rest is sent only once the client has read the first chunk: a client that waits for the whole body gets a cut one.
                        waited = await Task.WhenAny(firstChunk.Task, Task.Delay(WaitMs)).ConfigureAwait(false) == firstChunk.Task;
                        if (!waited)
                        {
                            break;
                        }
                    }

                    var size = (int)Math.Min(Chunk, Large - position);
                    for (var index = 0; index < size; index++)
                    {
                        buffer[index] = At(position + index);
                    }

                    await stream.WriteAsync(buffer, 0, size).ConfigureAwait(false);
                }

                listener.Stop();
                return (head, waited);
            });

            var response = await Call.Send(Runtime(url), Op("GET", null, BodyKind.Stream), new CallArgs(None, None, None, null), null, CancellationToken.None).ConfigureAwait(false);
            long count = 0;
            long sum = 0;
            using (var body = response.OpenBody())
            {
                var buffer = new byte[Chunk];
                for (var n = await body.ReadAsync(buffer, 0, buffer.Length).ConfigureAwait(false); n > 0; n = await body.ReadAsync(buffer, 0, buffer.Length).ConfigureAwait(false))
                {
                    for (var index = 0; index < n; index++)
                    {
                        sum += buffer[index];
                    }

                    count += n;
                    firstChunk.TrySetResult(true);
                }
            }

            var (received, waited) = await server.ConfigureAwait(false);
            Check.True(received.Contains("accept: */*"), string.Join("|", received));
            Check.True(waited, "the client read the first chunk before the server sent the rest");
            Check.Equal(0, response.Body.Length);
            Check.Equal(Large, count);
            Check.Equal(SumOf(Large), sum);
        }

        /// <summary>A server that answers each request with 200 and records its Content-Length and body.</summary>
        private static (string Url, Func<List<string>> Bodies, Action Stop) Echo()
        {
            var (url, listener) = Listen();
            var bodies = new List<string>();
            var stop = new CancellationTokenSource();
            _ = Task.Run(async () =>
            {
                while (!stop.IsCancellationRequested)
                {
                    TcpClient client;
                    try
                    {
                        client = await listener.AcceptTcpClientAsync().ConfigureAwait(false);
                    }
                    catch (Exception)
                    {
                        return;
                    }

                    using (client)
                    {
                        var stream = new BufferedStream(client.GetStream());
                        var head = ReadHead(stream);
                        var length = head.Where(line => line.StartsWith("content-length:", StringComparison.Ordinal)).Select(line => int.Parse(line.Substring(15).Trim())).FirstOrDefault();
                        var chunked = head.Contains("transfer-encoding: chunked");
                        var body = chunked ? ReadChunked(stream) : new byte[length];
                        if (!chunked)
                        {
                            ReadExactly(stream, body, length);
                        }

                        lock (bodies)
                        {
                            bodies.Add((chunked ? "chunked" : length.ToString(System.Globalization.CultureInfo.InvariantCulture)) + ":" + Encoding.UTF8.GetString(body));
                        }

                        var answer = Encoding.ASCII.GetBytes("HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
                        stream.Write(answer, 0, answer.Length);
                        stream.Flush();
                    }
                }
            });
            return (url, () =>
            {
                lock (bodies)
                {
                    return bodies.ToList();
                }
            }, () =>
            {
                stop.Cancel();
                listener.Stop();
            });
        }

        public static async Task ASeekableStreamBodyIsSentFromItsStartEachTimeAndOneThatCannotSeekOnlyOnce()
        {
            var (url, bodies, stop) = Echo();
            try
            {
                var transport = new HttpClientTransport();
                var options = new SendOptions(5000, CancellationToken.None);
                var seekable = new MemoryStream(Encoding.UTF8.GetBytes("xxhello"));
                seekable.Position = 2;
                var request = new HttpRequest("PUT", url + "/").WithBodyStream(seekable);

                await transport.Send(request, options).ConfigureAwait(false);
                await transport.Send(request, options).ConfigureAwait(false);

                Check.Equal("5:hello,5:hello", string.Join(",", bodies()));
                Check.True(seekable.CanRead, "the caller's stream is left open");

                var once = new HttpRequest("PUT", url + "/").WithBodyStream(new GeneratedBody(3, Task.CompletedTask));
                await transport.Send(once, options).ConfigureAwait(false);
                Check.Equal("chunked:" + Encoding.UTF8.GetString(new[] { At(0), At(1), At(2) }), bodies().Last());
                var error = await Check.ThrowsAsync<InvalidOperationException>(() => transport.Send(once, options)).ConfigureAwait(false);
                Check.Equal("a streamed request body can be sent once", error.Message);
            }
            finally
            {
                stop();
            }
        }

        public static async Task AMockRecordsAStreamBodyAndAStreamedRequestHasNoText()
        {
            var transport = new MockTransport();
            transport.Route("POST", "/op").Reply(200, new byte[] { 7, 8 });
            var runtime = new ClientRuntime("http://api.test", transport, new FakeClock(), new MiddlewareEntry[0], new Dictionary<string, MiddlewareEntry>(), new MiddlewareEntry[0], new EventListener[0], null, new SdkInfo("things", "1.0.0", "csharp"));

            var response = await Call.Send(runtime, Op("POST", BodyKind.Stream, BodyKind.Stream), new CallArgs(None, None, None, null, new MemoryStream(new byte[] { 1, 2, 3 })), null, CancellationToken.None).ConfigureAwait(false);

            var sent = transport.Calls().Single();
            Check.Equal("1,2,3", string.Join(",", sent.Body ?? new byte[0]));
            Check.Equal("application/octet-stream", sent.Header("content-type"));
            Check.Equal("7,8", string.Join(",", BodyStreams.ReadAll(response.OpenBody())));
            Check.Throws<InvalidOperationException>(() => new HttpRequest("POST", "http://api.test/").WithBodyStream(new MemoryStream()).Text());
            Check.True(new HttpRequest("POST", "http://api.test/").WithBodyStream(new MemoryStream()).ToString().Contains("Body = a stream"), "describes a stream body");
        }
    }
}
