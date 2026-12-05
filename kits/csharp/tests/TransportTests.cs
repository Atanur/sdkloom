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
    }
}
