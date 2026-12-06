// sdkloom C# kit: iterating over every item of a paginated operation.

using System;
using System.Collections.Generic;
using System.Runtime.CompilerServices;
using System.Threading;
using System.Threading.Tasks;

namespace Sdkloom.Runtime
{
    // @block       pagination.iterate
    // @summary     Walks the pages of a paginated operation lazily as an IAsyncEnumerable: fetches a page when its items run out, asks for the next call's parameters (a Maybe without a value ends), and observes cancellation between pages.
    // @versions    >=3
    // @source      [1] https://learn.microsoft.com/en-us/dotnet/api/system.collections.generic.iasyncenumerable-1
    // @quote       [1] "Exposes an enumerator that provides asynchronous iteration over values of a specified type."
    // @retrieved   2026-12-05
    // @tests       tests/PaginationTests.cs
    // @requirement SDKL-PAGE-001

    /// <summary>Iteration over every item of a paginated operation.</summary>
    public static class Pages
    {
        /// <summary>
        /// Every item of every page, fetched one page at a time as the caller iterates:
        /// <c>await foreach (var item in client.ListPaymentsAllAsync(...))</c>.
        /// </summary>
        public static async IAsyncEnumerable<T> Iterate<TParams, TPage, T>(
            TParams first,
            Func<TParams, CancellationToken, Task<TPage>> fetch,
            Func<TPage, IReadOnlyList<T>> items,
            Func<TParams, TPage, IReadOnlyList<T>, Maybe<TParams>> next,
            [EnumeratorCancellation] CancellationToken cancellationToken = default)
        {
            var current = new Maybe<TParams>(first);
            while (current.IsSet)
            {
                cancellationToken.ThrowIfCancellationRequested();
                var page = await fetch(current.Value, cancellationToken).ConfigureAwait(false);
                var found = items(page);
                foreach (var item in found)
                {
                    yield return item;
                }

                current = next(current.Value, page, found);
            }
        }
    }

    // @end

    // @block       pagination.link
    // @summary     Finds the next page's URL in a Link header (RFC 8288): splits link-values at commas outside <...>, reads the rel parameter (quoted or not, several relation types allowed, compared case-insensitively) and returns the target of rel="next"; resolves it against the base URL, refusing an origin other than the base's unless allow-listed.
    // @versions    >=3
    // @source      [1] https://www.rfc-editor.org/rfc/rfc8288#section-3
    // @quote       [1] "The Link header field provides a means for serialising one or more links into HTTP headers."
    // @quote       [1] "The rel parameter can, however, contain multiple link relation types."
    // @quote       [1] "MUST be compared character by character in a case-insensitive fashion."
    // @source      [2] https://developer.mozilla.org/en-US/docs/Web/API/URL/origin
    // @quote       [2] "For URLs using the ftp:, http:, https:, ws:, and wss: schemes, the protocol followed by //, followed by the host. Same as host, the port is only included if it's not the default for the protocol."
    // @retrieved   2026-12-06
    // @tests       tests/PaginationTests.cs
    // @requirement SDKL-PAGE-001

    /// <summary>Following Link headers to the next page.</summary>
    public static class Links
    {
        private static readonly System.Text.RegularExpressions.Regex LinkValue = new System.Text.RegularExpressions.Regex("<([^>]*)>([^,]*)", System.Text.RegularExpressions.RegexOptions.CultureInvariant);
        private static readonly System.Text.RegularExpressions.Regex Scheme = new System.Text.RegularExpressions.Regex("^[A-Za-z][A-Za-z0-9+.-]*:", System.Text.RegularExpressions.RegexOptions.CultureInvariant);

        /// <summary>The URL of the link with relation type "next" in a Link header, or null.</summary>
        public static string? Next(string? header)
        {
            if (header == null)
            {
                return null;
            }

            foreach (System.Text.RegularExpressions.Match match in LinkValue.Matches(header))
            {
                foreach (var param in match.Groups[2].Value.Split(';'))
                {
                    var equals = param.IndexOf('=');
                    if (equals < 0 || !string.Equals(param.Substring(0, equals).Trim(), "rel", StringComparison.OrdinalIgnoreCase))
                    {
                        continue;
                    }

                    var kinds = param.Substring(equals + 1).Trim().Trim('"').Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries);
                    foreach (var kind in kinds)
                    {
                        if (string.Equals(kind, "next", StringComparison.OrdinalIgnoreCase))
                        {
                            return match.Groups[1].Value;
                        }
                    }

                    break;
                }
            }

            return null;
        }

        /// <summary>A URL from the API resolved against the base URL: absolute as is, "//host/path" on the base's scheme, "/path" on the base's origin, else after it.</summary>
        public static string Resolve(string baseUrl, string url)
        {
            if (url.StartsWith("http://", StringComparison.OrdinalIgnoreCase) || url.StartsWith("https://", StringComparison.OrdinalIgnoreCase))
            {
                return url;
            }

            if (url.StartsWith("//", StringComparison.Ordinal))
            {
                var colon = baseUrl.IndexOf(":", StringComparison.Ordinal);
                return (colon < 0 ? baseUrl : baseUrl.Substring(0, colon)) + ":" + url;
            }

            if (url.StartsWith("/", StringComparison.Ordinal))
            {
                var schemeEnd = baseUrl.IndexOf("://", StringComparison.Ordinal);
                var originEnd = schemeEnd < 0 ? -1 : baseUrl.IndexOf('/', schemeEnd + 3);
                return (originEnd < 0 ? baseUrl : baseUrl.Substring(0, originEnd)) + url;
            }

            return baseUrl.TrimEnd('/') + "/" + url;
        }

        /// <summary>A URL's origin (scheme://host[:port], default port omitted), or null when it is not an absolute http(s) URL.</summary>
        public static string? HttpOrigin(string url)
        {
            if (!Uri.TryCreate(url, UriKind.Absolute, out var uri) || (uri.Scheme != Uri.UriSchemeHttp && uri.Scheme != Uri.UriSchemeHttps))
            {
                return null;
            }

            var host = uri.Host.ToLowerInvariant();
            if (host.Contains(":") && !host.StartsWith("[", StringComparison.Ordinal))
            {
                host = "[" + host + "]";
            }

            return uri.Scheme.ToLowerInvariant() + "://" + host + (uri.IsDefaultPort ? "" : ":" + uri.Port.ToString(System.Globalization.CultureInfo.InvariantCulture));
        }

        /// <summary>
        /// The next page's URL resolved against the base URL. A URL on another origin, or one that changes the scheme, is
        /// refused with an SdkArgumentException unless its origin is in allowedOrigins: a Link header from a proxy or a
        /// compromised server must not carry the request's credentials anywhere else.
        /// </summary>
        public static string ResolvePage(string baseUrl, string url, IReadOnlyList<string>? allowedOrigins)
        {
            if (Scheme.IsMatch(url) && !url.StartsWith("http://", StringComparison.OrdinalIgnoreCase) && !url.StartsWith("https://", StringComparison.OrdinalIgnoreCase))
            {
                throw new SdkArgumentException("pagination URL \"" + url + "\" is not an absolute http(s) URL");
            }

            var resolved = Resolve(baseUrl, url);
            var origin = HttpOrigin(resolved);
            if (origin == null)
            {
                throw new SdkArgumentException("pagination URL \"" + url + "\" is not an absolute http(s) URL");
            }

            var baseOrigin = HttpOrigin(baseUrl);
            if (baseOrigin == null)
            {
                throw new SdkArgumentException("base URL \"" + baseUrl + "\" is not an absolute http(s) URL");
            }

            if (!string.Equals(origin, baseOrigin, StringComparison.Ordinal))
            {
                if (allowedOrigins != null)
                {
                    foreach (var allowed in allowedOrigins)
                    {
                        if (string.Equals(origin, HttpOrigin(allowed), StringComparison.Ordinal))
                        {
                            return resolved;
                        }
                    }
                }

                throw new SdkArgumentException("pagination URL " + resolved + " is on " + origin + "; add " + origin + " to AllowedPaginationOrigins to follow it");
            }

            return resolved;
        }
    }

    // @end
}
