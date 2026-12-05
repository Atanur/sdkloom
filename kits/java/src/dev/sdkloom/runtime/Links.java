// sdkloom Java kit: following Link headers to the next page.
package dev.sdkloom.runtime;

import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

// @block       pagination.link
// @summary     Finds the next page's URL in a Link header (RFC 8288): splits link-values at commas outside <...>, reads the rel parameter (quoted or not, several relation types allowed, compared case-insensitively) and returns the target of rel="next"; resolves it against the base URL.
// @versions    >=8
// @source      [1] https://www.rfc-editor.org/rfc/rfc8288#section-3
// @quote       [1] "The Link header field provides a means for serialising one or more links into HTTP headers."
// @quote       [1] "The rel parameter can, however, contain multiple link relation types."
// @quote       [1] "MUST be compared character by character in a case-insensitive fashion."
// @retrieved   2026-12-06
// @tests       tests/dev/sdkloom/runtime/LinksTest.java
// @requirement SDKL-PAGE-001
public final class Links {
    private static final Pattern LINK_VALUE = Pattern.compile("<([^>]*)>([^,]*)");
    private static final Pattern ABSOLUTE = Pattern.compile("(?i)^https?://.*");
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

    /** A URL from the API resolved against the base URL: absolute as is, "/path" on the base's origin, else after it. */
    public static String resolve(String base, String url) {
        if (ABSOLUTE.matcher(url).matches()) {
            return url;
        }
        if (url.startsWith("/")) {
            Matcher origin = ORIGIN.matcher(base);
            return (origin.matches() ? origin.group(1) : base) + url;
        }
        return base.replaceAll("/+$", "") + "/" + url;
    }
}
// @end
