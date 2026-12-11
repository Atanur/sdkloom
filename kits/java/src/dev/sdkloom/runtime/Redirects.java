// sdkloom Java kit: following redirects.
package dev.sdkloom.runtime;

import java.net.URI;
import java.net.URISyntaxException;
import java.util.List;
import java.util.Locale;
import java.util.Map;

// @block       client.redirect
// @summary     Follows 301, 302, 303, 307 and 308 responses that have a Location, up to maxRedirects per attempt (0 turns it off): resolves Location against the request URL, never goes from https to http, turns 303 (and 301 or 302 of a method other than GET or HEAD) into a GET without body, Content-Type or Content-Length, and removes Authorization, Cookie and Proxy-Authorization once the origin changes. At the limit the last 3xx is the response.
// @versions    >=8
// @source      [1] https://www.rfc-editor.org/rfc/rfc9110#section-15.4
// @quote       [1] "The 3xx (Redirection) class of status code indicates that further action needs to be taken by the user agent in order to fulfill the request."
// @source      [2] https://www.rfc-editor.org/rfc/rfc3986#section-5
// @quote       [2] "This section defines the process of resolving a URI reference within a context that allows relative references so that the result is a string matching the <URI> syntax rule of Section 3."
// @retrieved   2026-12-11
// @tests       tests/dev/sdkloom/runtime/RedirectTest.java
// @requirement SDKL-HTTP-014
final class Redirects {
    /** The default for the maxRedirects client option. */
    static final int DEFAULT_MAX = 5;

    private static final String[] CREDENTIALS = {"authorization", "cookie", "proxy-authorization"};

    private Redirects() {
    }

    private static boolean isRedirect(int status) {
        return status == 301 || status == 302 || status == 303 || status == 307 || status == 308;
    }

    private static boolean isHttps(String url) {
        return url.regionMatches(true, 0, "https:", 0, "https:".length());
    }

    /** Sends the request with send and follows the redirects it gets; send itself never follows. */
    static HttpResponse follow(HttpRequest request, Next send, int maxRedirects) {
        HttpRequest current = request;
        for (int followed = 0; ; followed++) {
            HttpResponse response = send.call(current);
            if (followed >= maxRedirects || !isRedirect(response.status())) {
                return response;
            }
            String location = response.header("location");
            String target = location == null || location.trim().isEmpty() ? null : resolve(current.url(), location.trim());
            String toOrigin = target == null ? null : Links.httpOrigin(target);
            if (toOrigin == null || (isHttps(current.url()) && !isHttps(target))) {
                return response;
            }
            current = next(current, response.status(), target, !toOrigin.equals(Links.httpOrigin(current.url())));
        }
    }

    private static HttpRequest next(HttpRequest request, int status, String target, boolean otherOrigin) {
        String method = request.method().toUpperCase(Locale.ROOT);
        boolean read = method.equals("GET") || method.equals("HEAD");
        boolean toGet = status == 303 || ((status == 301 || status == 302) && !read);
        List<Map.Entry<String, String>> headers = request.headers();
        if (toGet) {
            headers = Headers.without(Headers.without(headers, "content-type"), "content-length");
        }
        if (otherOrigin) {
            for (String name : CREDENTIALS) {
                headers = Headers.without(headers, name);
            }
        }
        return toGet ? new HttpRequest("GET", target, headers, null) : new HttpRequest(request.method(), target, headers, request.body());
    }

    /** Location resolved against the URL it answered (RFC 3986, section 5) without its fragment, or null when it is not a URI. */
    static String resolve(String base, String location) {
        try {
            URI baseUri = new URI(base);
            String path = baseUri.getRawPath() == null || baseUri.getRawPath().isEmpty() ? "/" : baseUri.getRawPath();
            String withoutQuery = baseUri.getScheme() + "://" + baseUri.getRawAuthority() + path;
            // URI.resolve mishandles an empty path and a query-only reference; both are settled here.
            String resolved = location.startsWith("?")
                ? withoutQuery + location
                : new URI(withoutQuery + (baseUri.getRawQuery() == null ? "" : "?" + baseUri.getRawQuery())).resolve(new URI(location)).toString();
            int fragment = resolved.indexOf('#');
            return fragment < 0 ? resolved : resolved.substring(0, fragment);
        } catch (URISyntaxException | RuntimeException invalid) {
            return null;
        }
    }
}
// @end
