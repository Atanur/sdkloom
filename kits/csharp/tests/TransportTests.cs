using System;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

namespace Sdkloom.Runtime.Tests
{
    public static class TransportTests
    {
        /// <summary>A one-request HTTP/1.1 server; returns its base URL and the raw request it received.</summary>
        private static (string Url, Task<string> Received) Serve(string response, int delayMs = 0)
        {
            var listener = new TcpListener(IPAddress.Loopback, 0);
            listener.Start();
            var url = "http://127.0.0.1:" + ((IPEndPoint)listener.LocalEndpoint).Port;
            var received = Task.Run(async () =>
            {
                using var client = await listener.AcceptTcpClientAsync().ConfigureAwait(false);
                var stream = client.GetStream();
                var reader = new StreamReader(stream, Encoding.ASCII);
                var head = new StringBuilder();
                var length = 0;
                for (var line = await reader.ReadLineAsync().ConfigureAwait(false); !string.IsNullOrEmpty(line); line = await reader.ReadLineAsync().ConfigureAwait(false))
                {
                    head.Append(line).Append('\n');
                    if (line.StartsWith("Content-Length:", StringComparison.OrdinalIgnoreCase))
                    {
                        length = int.Parse(line.Substring(15).Trim());
                    }
                }

                var body = new char[length];
                var read = 0;
                while (read < length)
                {
                    read += await reader.ReadAsync(body, read, length - read).ConfigureAwait(false);
                }

                await Task.Delay(delayMs).ConfigureAwait(false);
                var bytes = Encoding.UTF8.GetBytes(response);
                try
                {
                    await stream.WriteAsync(bytes, 0, bytes.Length).ConfigureAwait(false);
                }
                catch (IOException)
                {
                    // The client gave up (a timeout test).
                }

                listener.Stop();
                return head + "\n" + new string(body);
            });
            return (url, received);
        }

        public static async Task SendsHeadersAndBodyAndReturnsErrorStatusesWithTheirBody()
        {
            var (url, received) = Serve("HTTP/1.1 404 Not Found\r\nContent-Type: application/json\r\nX-Request-Id: r1\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}");
            var request = new HttpRequest("POST", url + "/a?b=1").WithHeader("content-type", "application/json").WithHeader("authorization", "Bearer t").WithBody(Encoding.UTF8.GetBytes("{\"x\":1}"));

            var response = await new HttpClientTransport().Send(request, new SendOptions(5000, CancellationToken.None));

            var raw = await received;
            Check.True(raw.StartsWith("POST /a?b=1 HTTP/1.1\n", StringComparison.Ordinal), raw);
            Check.True(raw.Contains("authorization: Bearer t") || raw.Contains("Authorization: Bearer t"), raw);
            Check.True(raw.EndsWith("\n{\"x\":1}", StringComparison.Ordinal), raw);
            Check.Equal(404, response.Status);
            Check.Equal("r1", response.Header("x-request-id"));
            Check.Equal("application/json", response.Header("Content-Type"));
            Check.Equal("{}", response.Text());
        }

        public static async Task RedirectsAreReturnedNotFollowed()
        {
            var (url, _) = Serve("HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:1/elsewhere\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");

            var response = await new HttpClientTransport().Send(new HttpRequest("GET", url + "/"), new SendOptions(5000, CancellationToken.None));

            Check.Equal(302, response.Status);
        }

        public static async Task ATimeoutIsATransportErrorButCancellationStaysCancellation()
        {
            var (url, _) = Serve("HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n", 2000);
            var timeout = await Check.ThrowsAsync<TransportException>(() => new HttpClientTransport().Send(new HttpRequest("GET", url + "/"), new SendOptions(50, CancellationToken.None)));
            Check.Equal("timeout", timeout.Reason);

            var (other, _) = Serve("HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n", 2000);
            using var cancel = new CancellationTokenSource(50);
            await Check.ThrowsAsync<OperationCanceledException>(() => new HttpClientTransport().Send(new HttpRequest("GET", other + "/"), new SendOptions(null, cancel.Token)));
        }

        public static async Task AFailedConnectionIsANetworkError()
        {
            var error = await Check.ThrowsAsync<TransportException>(() => new HttpClientTransport().Send(new HttpRequest("GET", "http://127.0.0.1:1/"), new SendOptions(2000, CancellationToken.None)));

            Check.Equal("network", error.Reason);
            Check.Equal("TransportError", error.Name);
        }

        public static async Task StreamHandsOverASuccessfulBodyAsItArrivesPastTheTimeout()
        {
            var listener = new TcpListener(IPAddress.Loopback, 0);
            listener.Start();
            var url = "http://127.0.0.1:" + ((IPEndPoint)listener.LocalEndpoint).Port;
            var release = new TaskCompletionSource<bool>();
            var server = Task.Run(async () =>
            {
                using var client = await listener.AcceptTcpClientAsync().ConfigureAwait(false);
                var stream = client.GetStream();
                var reader = new StreamReader(stream, Encoding.ASCII);
                for (var line = await reader.ReadLineAsync().ConfigureAwait(false); !string.IsNullOrEmpty(line); line = await reader.ReadLineAsync().ConfigureAwait(false))
                {
                }

                var first = Encoding.ASCII.GetBytes("HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\nconnection: close\r\n\r\ndata: one\n\n");
                await stream.WriteAsync(first, 0, first.Length).ConfigureAwait(false);
                await release.Task.ConfigureAwait(false);
                var second = Encoding.ASCII.GetBytes("data: two\n\n");
                await stream.WriteAsync(second, 0, second.Length).ConfigureAwait(false);
                listener.Stop();
            });

            var response = await new HttpClientTransport().Send(new HttpRequest("GET", url + "/events"), new SendOptions(100, CancellationToken.None, stream: true)).ConfigureAwait(false);
            var events = new List<string>();
            await foreach (var item in EventStreams.Read<string>(response, null).ConfigureAwait(false))
            {
                events.Add(item.Data);
                if (events.Count == 1)
                {
                    await Task.Delay(200).ConfigureAwait(false);
                    release.SetResult(true);
                }
            }

            await server.ConfigureAwait(false);
            Check.Equal(0, response.Body.Length);
            Check.Equal("one,two", string.Join(",", events));
        }

        public static async Task ABodyThatEndsBeforeItsContentLengthIsANetworkError()
        {
            var (url, _) = Serve("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 100\r\nConnection: close\r\n\r\n{\"a\":1}");

            var error = await Check.ThrowsAsync<TransportException>(() => new HttpClientTransport().Send(new HttpRequest("GET", url + "/"), new SendOptions(5000, CancellationToken.None)));

            Check.Equal("network", error.Reason);
            Check.Equal(true, error.Retryable);
        }

        public static async Task AChunkedBodyIsReadWhole()
        {
            var (url, _) = Serve("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n4\r\n{\"a\"\r\n4\r\n:1}\n\r\n0\r\n\r\n");

            var response = await new HttpClientTransport().Send(new HttpRequest("GET", url + "/"), new SendOptions(5000, CancellationToken.None));

            Check.Equal("{\"a\":1}\n", response.Text());
        }

        public static async Task DisposeReleasesTheOwnClientButLeavesAGivenOneAlone()
        {
            using var given = new System.Net.Http.HttpClient();
            var borrowed = new HttpClientTransport(given);
            var owned = new HttpClientTransport();

            borrowed.Dispose();
            owned.Dispose();

            await Check.ThrowsAsync<ObjectDisposedException>(() => owned.Send(new HttpRequest("GET", "http://127.0.0.1:1/"), new SendOptions(1000, CancellationToken.None)));
            var (other, _) = Serve("HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
            var response = await new HttpClientTransport(given).Send(new HttpRequest("GET", other + "/"), new SendOptions(5000, CancellationToken.None));
            Check.Equal(200, response.Status);
        }

        public static async Task AStreamedErrorResponseIsBufferedAndItsConnectionReleased()
        {
            var (url, _) = Serve("HTTP/1.1 503 Service Unavailable\r\nContent-Length: 4\r\nConnection: close\r\n\r\ndown");

            var response = await new HttpClientTransport().Send(new HttpRequest("GET", url + "/"), new SendOptions(5000, CancellationToken.None, stream: true));

            Check.Equal(503, response.Status);
            Check.Equal(null, response.Stream);
            Check.Equal("down", response.Text());
        }
    }
}
