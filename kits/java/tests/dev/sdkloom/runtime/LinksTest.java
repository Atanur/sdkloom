// @requirement SDKL-PAGE-001
package dev.sdkloom.runtime;

import static dev.sdkloom.runtime.Assert.assertEquals;
import static dev.sdkloom.runtime.Assert.assertThrows;

import java.util.Collections;

public final class LinksTest {
    @Test
    public void nextReadsRelNextQuotedOrNotAmongSeveralTypesInAnyCase() {
        assertEquals("https://a.test/x?page=2&s=a,b", Links.next("<https://a.test/x?page=2&s=a,b>; rel=\"next\", <https://a.test/x?page=9>; rel=\"last\""));
        assertEquals("https://a.test/x?page=3", Links.next("<https://a.test/x?page=1>; rel=\"prev first\", <https://a.test/x?page=3>; REL=\"Next last\""));
        assertEquals("/x?page=4", Links.next("</x?page=4>; title=more; rel=next"));
        assertEquals(null, Links.next("<https://a.test/x?page=1>; rel=\"prev\""));
        assertEquals(null, Links.next(null));
    }

    @Test
    public void resolveKeepsAbsoluteUrlsAndJoinsRelativeOnes() {
        assertEquals("https://a.test/v1/x?page=2", Links.resolve("https://a.test/v1/", "/v1/x?page=2"));
        assertEquals("https://a.test/v1/x?page=2", Links.resolve("https://a.test/v1", "x?page=2"));
        assertEquals("https://b.test/y", Links.resolve("https://a.test/v1", "https://b.test/y"));
        assertEquals("https://b.test/y", Links.resolve("https://a.test/v1", "//b.test/y"));
    }

    @Test
    public void resolvePageRefusesAnotherOriginOrASchemeChangeUnlessAllowed() {
        assertEquals("https://a.test/v2?page=2", Links.resolvePage("https://a.test/v1", "/v2?page=2", Collections.<String>emptyList()));
        assertEquals("https://a.test/v2?page=2", Links.resolvePage("https://a.test/v1", "https://a.test/v2?page=2", Collections.<String>emptyList()));
        assertEquals("https://a.test:443/v2", Links.resolvePage("https://a.test:443/v1", "https://a.test:443/v2", Collections.<String>emptyList()));
        assertEquals("https://b.test/y", Links.resolvePage("https://a.test", "https://b.test/y", Collections.singletonList("https://b.test")));
        assertThrows(ArgumentException.class, () -> Links.resolvePage("https://a.test", "https://b.test/y", Collections.<String>emptyList()));
        assertThrows(ArgumentException.class, () -> Links.resolvePage("https://a.test", "http://a.test/y", Collections.<String>emptyList()));
        assertThrows(ArgumentException.class, () -> Links.resolvePage("https://a.test", "mailto:someone@example.com", Collections.<String>emptyList()));
    }
}
