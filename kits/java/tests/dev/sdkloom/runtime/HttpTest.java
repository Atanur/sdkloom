// @requirement SDKL-HTTP-001
// @requirement SDKL-HTTP-002
// @requirement SDKL-HTTP-003
// @requirement SDKL-HTTP-014
package dev.sdkloom.runtime;

import static dev.sdkloom.runtime.TestData.entry;
import static dev.sdkloom.runtime.TestData.mapOf;
import static dev.sdkloom.runtime.TestData.listOf;
import static dev.sdkloom.runtime.Assert.assertEquals;
import static dev.sdkloom.runtime.Assert.assertNull;
import static dev.sdkloom.runtime.Assert.assertThrows;

import java.io.ByteArrayInputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.AbstractMap.SimpleImmutableEntry;
import java.util.Arrays;
import java.util.List;
import java.util.Map;

public class HttpTest {
    @Test
    public void headersAreCaseInsensitiveAndReplaced() {
        HttpRequest request = new HttpRequest("GET", "https://a.test/x").withHeader("Accept", "a").withHeader("accept", "b");

        assertEquals("b", request.header("ACCEPT"));
        assertEquals(listOf(entry("accept", "b")), request.headers());
    }

    @Test
    public void requestsAreImmutable() {
        HttpRequest original = new HttpRequest("GET", "https://a.test/x");
        HttpRequest changed = original.withHeader("x", "1").withUrl("https://b.test/").withoutHeader("x").withBody(new byte[] {1});

        assertEquals(listOf(), original.headers());
        assertEquals("https://a.test/x", original.url());
        assertNull(original.body());
        assertEquals("https://b.test/", changed.url());
        assertNull(changed.header("x"));
        assertEquals(new byte[] {1}, changed.body());
    }

    @Test
    public void aStreamBodyIsTakenOnceAndNeverReadBehindTheCallersBack() {
        InputStream source = new ByteArrayInputStream(new byte[] {1, 2});
        HttpRequest request = HttpRequest.streaming("POST", "https://a.test/x", listOf(), source).withHeader("x", "1");
        HttpRequest copy = request.withUrl("https://b.test/");

        assertEquals(true, copy.streamed());
        assertThrows(IllegalStateException.class, request::body);
        assertThrows(IllegalStateException.class, request::text);
        assertEquals(source, request.bodyStream());
        IllegalStateException resent = assertThrows(IllegalStateException.class, copy::bodyStream);
        assertEquals(true, resent.getMessage().contains("can be sent once"));
        assertEquals(false, new HttpRequest("GET", "https://a.test/x").streamed());
        assertNull(new HttpRequest("GET", "https://a.test/x").bodyStream());
    }

    @Test
    public void buildEncodesPathParametersAndKeepsQueryOrder() {
        List<Map.Entry<String, ?>> query = Arrays.asList(
            entry("b", "2"), entry("a", listOf("x", "y")), new SimpleImmutableEntry<>("skip", null), entry("flag", true));

        String url = Urls.build("https://api.test/v1/", "/orders/{id}/items", mapOf("id", "a b/c"), query);

        assertEquals("https://api.test/v1/orders/a%20b%2Fc/items?b=2&a=x&a=y&flag=true", url);
    }

    @Test
    public void aPathParameterOfDotsIsRefused() {
        for (String value : new String[] {".", ".."}) {
            ArgumentException error = assertThrows(ArgumentException.class, () -> Urls.build("https://a.test", "/f/{id}", mapOf("id", value), TestData.<Map.Entry<String, ?>>listOf()));
            assertEquals("ArgumentError", error.name());
        }
        assertEquals("https://a.test/f/a..b", Urls.build("https://a.test", "/f/{id}", mapOf("id", "a..b"), TestData.<Map.Entry<String, ?>>listOf()));
    }

    @Test
    public void encodingMatchesTheTypeScriptAndPythonKits() {
        String url = Urls.build("https://a.test", "/p/{v}", mapOf("v", "!'()*~-_."), listOf(entry("q", "a b*~!")));

        assertEquals("https://a.test/p/!'()*~-_.?q=a+b*%7E%21", url);
    }

    @Test
    public void numbersInUrlsLookTheSameInEveryLanguage() {
        String url = Urls.build("https://a.test", "/n/{id}", mapOf("id", 7L), listOf(entry("x", 1.5), entry("y", 2.0), entry("z", 1e-7), entry("w", 1e23)));

        assertEquals("https://a.test/n/7?x=1.5&y=2&z=1e-7&w=1e%2B23", url);
    }

    @Test
    public void aMissingPathParameterIsAnError() {
        IllegalArgumentException error = assertThrows(IllegalArgumentException.class, () -> Urls.build("https://a.test", "/x/{id}", mapOf(), listOf()));

        assertEquals("missing path parameter id", error.getMessage());
    }

    @Test
    public void responsesReadTextJsonAndHeaders() {
        HttpResponse response = new HttpResponse(200, listOf(entry("Content-Type", "application/json")), "{\"a\":1}".getBytes(StandardCharsets.UTF_8));

        assertEquals("{\"a\":1}", response.text());
        assertEquals(Json.parse("{\"a\":1}"), response.json());
        assertEquals(Json.parse("{\"a\":1}"), response.json());
        assertEquals("application/json", response.header("content-type"));
    }

    @Test
    public void anEmptyBodyHasNoJsonValue() {
        assertNull(new HttpResponse(204, listOf(), new byte[0]).json());
    }
}
