// @requirement SDKL-PAGE-001
package dev.sdkloom.runtime;

import static dev.sdkloom.runtime.Assert.assertEquals;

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
    }
}
