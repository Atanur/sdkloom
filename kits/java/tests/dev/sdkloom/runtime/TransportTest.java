// @requirement SDKL-HTTP-004
package dev.sdkloom.runtime;

import static dev.sdkloom.runtime.Assert.assertEquals;
import static dev.sdkloom.runtime.Assert.assertThrows;

import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.ProxySelector;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import javax.net.ssl.SSLContext;

public class TransportTest {
    private static String serve(HttpServer server) {
        server.createContext("/", (exchange) -> {
            byte[] request = exchange.getRequestBody().readAllBytes();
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
            } else if (exchange.getRequestMethod().equals("POST")) {
                status = 201;
                exchange.getResponseHeaders().add("x-echo", String.valueOf(exchange.getRequestHeaders().getFirst("x-test")));
                exchange.getResponseHeaders().add("x-method", exchange.getRequestMethod());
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

    private static HttpServer server() throws IOException {
        return HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
    }

    @Test
    public void sendsMethodHeadersAndBody() throws IOException {
        HttpServer server = server();
        try {
            String base = serve(server);
            HttpRequest request = new HttpRequest("POST", base + "/echo", List.of(Map.entry("x-test", "1")), "hi".getBytes(StandardCharsets.UTF_8));

            HttpResponse response = new JdkTransport().send(request, new SendOptions(null));

            assertEquals(201, response.status());
            assertEquals("1", response.header("x-echo"));
            assertEquals("POST", response.header("X-Method"));
            assertEquals("got:hi", response.text());
        } finally {
            server.stop(0);
        }
    }

    @Test
    public void anErrorStatusIsAResponseNotAFailure() throws IOException {
        HttpServer server = server();
        try {
            HttpResponse response = new JdkTransport().send(new HttpRequest("GET", serve(server) + "/missing"), new SendOptions(null));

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
                () -> new JdkTransport().send(new HttpRequest("GET", base + "/slow"), new SendOptions(50L)));

            assertEquals("timeout", error.reason());
            assertEquals("TransportError", error.name());
        } finally {
            server.stop(0);
        }
    }

    @Test
    public void reportsANetworkFailure() {
        TransportException error = assertThrows(TransportException.class,
            () -> new JdkTransport().send(new HttpRequest("GET", "http://127.0.0.1:1/"), new SendOptions(null)));

        assertEquals("network", error.reason());
    }

    @Test
    public void routesRequestsThroughAProxy() throws Exception {
        HttpServer server = server();
        try {
            String base = serve(server);
            ProxySelector proxy = ProxySelector.of(new InetSocketAddress("127.0.0.1", server.getAddress().getPort()));

            HttpResponse response = new JdkTransport(proxy, SSLContext.getDefault()).send(new HttpRequest("GET", "http://api.example.invalid/proxied"), new SendOptions(null));

            assertEquals("http://api.example.invalid/proxied", response.text());
        } finally {
            server.stop(0);
        }
    }
}
