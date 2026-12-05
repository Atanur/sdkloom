// @requirement SDKL-HTTP-004
package dev.sdkloom.runtime;

import static dev.sdkloom.runtime.Assert.assertEquals;
import static dev.sdkloom.runtime.Assert.assertThrows;
import static dev.sdkloom.runtime.Assert.assertTrue;

import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.ProxySelector;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.Map;
import javax.net.ssl.SSLContext;

public class UrlConnectionTransportTest extends TransportContract {
    @Override
    protected Transport transport(ProxySelector proxy, SSLContext sslContext) {
        return new UrlConnectionTransport(proxy, sslContext);
    }

    /** HttpURLConnection would silently turn a GET with a body into a POST; the transport refuses it instead. */
    @Test
    public void aGetWithABodyIsRefusedNotSentAsPost() {
        HttpRequest request = new HttpRequest("GET", "http://127.0.0.1:1/x", Collections.<Map.Entry<String, String>>emptyList(), "x".getBytes(StandardCharsets.UTF_8));

        TransportException error = assertThrows(TransportException.class, () -> new UrlConnectionTransport().send(request, new SendOptions(null)));

        assertTrue(error.getCause().getMessage().contains("cannot send a body with GET"));
    }

    /** HttpURLConnection refuses PATCH; Java 8 to 15 allow setting it anyway, newer JVMs get a clear error. */
    @Test
    public void sendsPatchWhereTheJvmAllowsIt() throws IOException {
        HttpServer server = server();
        try {
            String base = serve(server);
            HttpRequest request = new HttpRequest("PATCH", base + "/thing", Collections.<Map.Entry<String, String>>emptyList(), "x".getBytes(StandardCharsets.UTF_8));
            try {
                HttpResponse response = new UrlConnectionTransport().send(request, new SendOptions(null));
                assertEquals("PATCH", response.header("x-method"));
            } catch (TransportException error) {
                assertTrue(String.valueOf(error.getCause().getMessage()).contains("use the Java 11+ package"));
            }
        } finally {
            server.stop(0);
        }
    }
}
