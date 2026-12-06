// sdkloom Java kit: following Link headers to the next page.
package dev.sdkloom.runtime;

import java.net.URI;
import java.util.List;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

// @block       pagination.link
// @summary     Finds the next page's URL in a Link header (RFC 8288): splits link-values at commas outside <...>, reads the rel parameter (quoted or not, several relation types allowed, compared case-insensitively) and returns the target of rel="next"; resolves it against the base URL, refusing an origin other than the base's unless allow-listed.
// @versions    >=8
// @source      [1] https://www.rfc-editor.org/rfc/rfc8288#section-3
// @quote       [1] "The Link header field provides a means for serialising one or more links into HTTP headers."
// @quote       [1] "The rel parameter can, however, contain multiple link relation types."
// @quote       [1] "MUST be compared character by character in a case-insensitive fashion."
// @source      [2] https://developer.mozilla.org/en-US/docs/Web/API/URL/origin
// @quote       [2] "For URLs using the ftp:, http:, https:, ws:, and wss: schemes, the protocol followed by //, followed by the host. Same as host, the port is only included if it's not the default for the protocol."
// @retrieved   2026-12-06
// @tests       tests/dev/sdkloom/runtime/LinksTest.java
// @requirement SDKL-PAGE-001
public final class Links {
    private static final Pattern LINK_VALUE = Pattern.compile("<([^>]*)>([^,]*)");
    private static final Pattern ABSOLUTE = Pattern.compile("(?i)^https?://.*");
    private static final Pattern OTHER_SCHEME = Pattern.compile("(?i)^[a-z][a-z0-9+.-]*:.*");
    private static final Pattern ORIGIN = Pattern.compile("(?i)^(https?://[^/]+).*$");

    private Links() {
    }

    /** The URL of the link with relation type "next" in a Link header, or null. */
    public static String next(String header) {
        if (header == null) {
            return null;
        }
        Matcher matcher = LINK_VALUE.matcher(header);
        while (matcher.find()) {
            for (String param : matcher.group(2).split(";")) {
                int equals = param.indexOf('=');
                if (equals < 0 || !param.substring(0, equals).trim().equalsIgnoreCase("rel")) {
                    continue;
                }
                String types = param.substring(equals + 1).trim().replaceAll("^\"|\"$", "").toLowerCase(Locale.ROOT);
                for (String type : types.split("\\s+")) {
                    if (type.equals("next")) {
                        return matcher.group(1);
                    }
                }
                break;
            }
        }
        return null;
    }

    /** A URL from the API resolved against the base URL: absolute as is, "//host/path" on the base's scheme, "/path" on the base's origin, else after it. */
    public static String resolve(String base, String url) {
        if (ABSOLUTE.matcher(url).matches()) {
            return url;
        }
        if (url.startsWith("//")) {
            return base.replaceAll("(?i)^(https?:).*$", "$1") + url;
        }
        if (url.startsWith("/")) {
            Matcher origin = ORIGIN.matcher(base);
            return (origin.matches() ? origin.group(1) : base) + url;
        }
        return base.replaceAll("/+$", "") + "/" + url;
    }

    /** A URL's origin (scheme://host[:port], default port omitted), or null when it is not an absolute http(s) URL. */
    public static String httpOrigin(String url) {
        try {
            URI uri = new URI(url);
            String scheme = uri.getScheme();
            String host = uri.getHost();
            if (scheme == null || host == null) {
                return null;
            }
            scheme = scheme.toLowerCase(Locale.ROOT);
            if (!scheme.equals("http") && !scheme.equals("https")) {
                return null;
            }
            host = host.toLowerCase(Locale.ROOT);
            if (host.indexOf(':') >= 0 && !host.startsWith("[")) {
                host = "[" + host + "]";
            }
            int port = uri.getPort();
            if (port < 0 || (scheme.equals("http") && port == 80) || (scheme.equals("https") && port == 443)) {
                return scheme + "://" + host;
            }
            return scheme + "://" + host + ":" + port;
        } catch (Exception error) {
            return null;
        }
    }

    /**
     * The next page's URL resolved against the base URL. A URL on another origin, or one that changes the scheme, is
     * refused with an ArgumentException unless its origin is in allowedOrigins: a Link header from a proxy or a
     * compromised server must not carry the request's credentials anywhere else.
     */
    public static String resolvePage(String base, String target, List<String> allowedOrigins) {
        if (OTHER_SCHEME.matcher(target).matches() && !ABSOLUTE.matcher(target).matches()) {
            throw new ArgumentException("pagination URL \"" + target + "\" is not an absolute http(s) URL");
        }
        String resolved = resolve(base, target);
        String origin = httpOrigin(resolved);
        if (origin == null) {
            throw new ArgumentException("pagination URL \"" + target + "\" is not an absolute http(s) URL");
        }
        String baseOrigin = httpOrigin(base);
        if (baseOrigin == null) {
            throw new ArgumentException("base URL \"" + base + "\" is not an absolute http(s) URL");
        }
        if (!origin.equals(baseOrigin)) {
            if (allowedOrigins != null) {
                for (String allowed : allowedOrigins) {
                    if (origin.equals(httpOrigin(allowed))) {
                        return resolved;
                    }
                }
            }
            throw new ArgumentException("pagination URL " + resolved + " is on " + origin + "; add " + origin + " to allowPaginationOrigin to follow it");
        }
        return resolved;
    }
}
// @end
