// @requirement SDKL-HTTP-004
// @requirement SDKL-HTTP-014
// @requirement SDKL-HTTP-015
package dev.sdkloom.runtime;

import static dev.sdkloom.runtime.TestData.entry;
import static dev.sdkloom.runtime.TestData.listOf;
import static dev.sdkloom.runtime.Assert.assertEquals;
import static dev.sdkloom.runtime.Assert.assertThrows;

import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.Proxy;
import java.net.ProxySelector;
import java.net.SocketAddress;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import javax.net.ssl.SSLContext;

/** What every transport must do; JdkTransportTest and UrlConnectionTransportTest run it against their transport. */
public abstract class TransportContract {
    protected abstract Transport transport(ProxySelector proxy, SSLContext sslContext);

    private Transport transport() {
        return transport(null, null);
    }

    /** A proxy selector that always answers the given local server (ProxySelector.of needs Java 9). */
    private static ProxySelector proxyTo(final InetSocketAddress address) {
        return new ProxySelector() {
            @Override
            public List<Proxy> select(URI uri) {
                return Collections.singletonList(new Proxy(Proxy.Type.HTTP, address));
            }

            @Override
            public void connectFailed(URI uri, SocketAddress socket, IOException error) {
            }
        };
    }

    static String serve(HttpServer server) {
        server.createContext("/", (exchange) -> {
            byte[] request = TestData.readAll(exchange.getRequestBody());
            String path = exchange.getRequestURI().toString();
            int status = 200;
            byte[] body;
            if (path.equals("/slow")) {
                try {
                    Thread.sleep(500);
                } catch (InterruptedException error) {
                    Thread.currentThread().interrupt();
                }
                body = new byte[0];
            } else if (path.equals("/missing")) {
                status = 404;
                body = "{\"message\":\"no\"}".getBytes(StandardCharsets.UTF_8);
            } else if (!exchange.getRequestMethod().equals("GET")) {
                status = 201;
                exchange.getResponseHeaders().add("x-echo", String.valueOf(exchange.getRequestHeaders().getFirst("x-test")));
                exchange.getResponseHeaders().add("x-method", exchange.getRequestMethod());
                exchange.getResponseHeaders().add("x-length", String.valueOf(exchange.getRequestHeaders().getFirst("content-length")));
                body = ("got:" + new String(request, StandardCharsets.UTF_8)).getBytes(StandardCharsets.UTF_8);
            } else {
                body = path.getBytes(StandardCharsets.UTF_8);
            }
            exchange.sendResponseHeaders(status, body.length == 0 ? -1 : body.length);
            try (OutputStream out = exchange.getResponseBody()) {
                out.write(body);
            } catch (IOException error) {
                // The client gave up (timeout test); nothing to do.
            }
        });
        server.start();
        return "http://127.0.0.1:" + server.getAddress().getPort();
    }

    static HttpServer server() throws IOException {
        return HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
    }

    @Test
    public void sendsMethodHeadersAndBody() throws IOException {
        HttpServer server = server();
        try {
            String base = serve(server);
            HttpRequest request = new HttpRequest("POST", base + "/echo", listOf(entry("x-test", "1")), "hi".getBytes(StandardCharsets.UTF_8));

            HttpResponse response = transport().send(request, new SendOptions(null));

            assertEquals(201, response.status());
            assertEquals("1", response.header("x-echo"));
            assertEquals("POST", response.header("X-Method"));
            assertEquals("got:hi", response.text());
        } finally {
            server.stop(0);
        }
    }

    @Test
    public void streamHandsOverASuccessfulBodyAsItArrivesAndStillReadsAnErrorBody() throws Exception {
        HttpServer server = server();
        java.util.concurrent.CountDownLatch release = new java.util.concurrent.CountDownLatch(1);
        server.createContext("/events", (exchange) -> {
            exchange.getResponseHeaders().add("content-type", "text/event-stream");
            exchange.sendResponseHeaders(200, 0);
            try (OutputStream out = exchange.getResponseBody()) {
                out.write("data: one\n\n".getBytes(StandardCharsets.UTF_8));
                out.flush();
                release.await(5, java.util.concurrent.TimeUnit.SECONDS);
                out.write("data: two\n\n".getBytes(StandardCharsets.UTF_8));
            } catch (InterruptedException error) {
                Thread.currentThread().interrupt();
            }
        });
        try {
            String base = serve(server);
            HttpResponse response = transport().send(new HttpRequest("GET", base + "/events"), new SendOptions(5000L, true));
            EventStream<String> events = new EventStream<>(response.bodyStream(), null);
            String first = events.next().data();
            release.countDown();
            String second = events.next().data();
            HttpResponse missing = transport().send(new HttpRequest("GET", base + "/missing"), new SendOptions(null, true));

            assertEquals("one", first);
            assertEquals("two", second);
            assertEquals(false, events.hasNext());
            assertEquals(404, missing.status());
            assertEquals(Json.parse("{\"message\":\"no\"}"), missing.json());
        } finally {
            server.stop(0);
        }
    }

    @Test
    public void anEmptyPostSendsContentLengthZero() throws IOException {
        HttpServer server = server();
        try {
            HttpResponse response = transport().send(new HttpRequest("POST", serve(server) + "/empty"), new SendOptions(null));

            assertEquals(201, response.status());
            assertEquals("0", response.header("x-length"));
        } finally {
            server.stop(0);
        }
    }

    @Test
    public void anErrorStatusIsAResponseNotAFailure() throws IOException {
        HttpServer server = server();
        try {
            HttpResponse response = transport().send(new HttpRequest("GET", serve(server) + "/missing"), new SendOptions(null));

            assertEquals(404, response.status());
            assertEquals(Json.parse("{\"message\":\"no\"}"), response.json());
        } finally {
            server.stop(0);
        }
    }

    @Test
    public void reportsATimeout() throws IOException {
        HttpServer server = server();
        try {
            String base = serve(server);
            TransportException error = assertThrows(TransportException.class,
                () -> transport().send(new HttpRequest("GET", base + "/slow"), new SendOptions(50L)));

            assertEquals("timeout", error.reason());
            assertEquals("TransportError", error.name());
        } finally {
            server.stop(0);
        }
    }

    @Test
    public void reportsANetworkFailure() {
        TransportException error = assertThrows(TransportException.class,
            () -> transport().send(new HttpRequest("GET", "http://127.0.0.1:1/"), new SendOptions(null)));

        assertEquals("network", error.reason());
    }

    /** A server whose "/redirect" answers 302 to "/target", "/chunked" sends its body in chunks and "/truncated" announces 16 bytes more than it sends. */
    private static String serveOddities(HttpServer server) {
        server.createContext("/", (exchange) -> {
            String path = exchange.getRequestURI().getPath();
            byte[] body = "hello world".getBytes(StandardCharsets.UTF_8);
            if (path.equals("/redirect")) {
                exchange.getResponseHeaders().add("location", "/target");
                exchange.sendResponseHeaders(302, -1);
                exchange.close();
            } else if (path.equals("/chunked")) {
                exchange.sendResponseHeaders(200, 0);
                try (OutputStream out = exchange.getResponseBody()) {
                    out.write(body, 0, 5);
                    out.flush();
                    out.write(body, 5, body.length - 5);
                }
            } else if (path.equals("/truncated")) {
                exchange.sendResponseHeaders(200, body.length + 16L);
                OutputStream out = exchange.getResponseBody();
                out.write(body);
                out.flush();
                exchange.close();
            } else {
                exchange.sendResponseHeaders(200, 0);
                exchange.close();
            }
        });
        server.start();
        return "http://127.0.0.1:" + server.getAddress().getPort();
    }

    @Test
    public void aRedirectIsReturnedNotFollowed() throws IOException {
        HttpServer server = server();
        try {
            String base = serveOddities(server);

            HttpResponse response = transport().send(new HttpRequest("GET", base + "/redirect"), new SendOptions(null));

            assertEquals(302, response.status());
            assertEquals("/target", response.header("location"));
        } finally {
            server.stop(0);
        }
    }

    @Test
    public void aChunkedBodyIsReadWhole() throws IOException {
        HttpServer server = server();
        try {
            String base = serveOddities(server);

            assertEquals("hello world", transport().send(new HttpRequest("GET", base + "/chunked"), new SendOptions(null)).text());
        } finally {
            server.stop(0);
        }
    }

    @Test
    public void aBodyShorterThanItsContentLengthIsANetworkFailure() throws IOException {
        HttpServer server = server();
        try {
            String base = serveOddities(server);

            TransportException error = assertThrows(TransportException.class,
                () -> transport().send(new HttpRequest("GET", base + "/truncated"), new SendOptions(null)));

            assertEquals("network", error.reason());
        } finally {
            server.stop(0);
        }
    }

    @Test
    public void routesRequestsThroughAProxy() throws Exception {
        HttpServer server = server();
        try {
            String base = serve(server);
            ProxySelector proxy = proxyTo(new InetSocketAddress("127.0.0.1", server.getAddress().getPort()));

            HttpResponse response = transport(proxy, SSLContext.getDefault()).send(new HttpRequest("GET", "http://api.example.invalid/proxied"), new SendOptions(null));

            assertEquals("http://api.example.invalid/proxied", response.text());
        } finally {
            server.stop(0);
        }
    }
}
