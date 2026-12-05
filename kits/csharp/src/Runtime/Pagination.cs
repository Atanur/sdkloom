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
    // @summary     Finds the next page's URL in a Link header (RFC 8288): splits link-values at commas outside <...>, reads the rel parameter (quoted or not, several relation types allowed, compared case-insensitively) and returns the target of rel="next"; resolves it against the base URL.
    // @versions    >=3
    // @source      [1] https://www.rfc-editor.org/rfc/rfc8288#section-3
    // @quote       [1] "The Link header field provides a means for serialising one or more links into HTTP headers."
    // @quote       [1] "The rel parameter can, however, contain multiple link relation types."
    // @quote       [1] "MUST be compared character by character in a case-insensitive fashion."
    // @retrieved   2026-12-06
    // @tests       tests/PaginationTests.cs
    // @requirement SDKL-PAGE-001

    /// <summary>Following Link headers to the next page.</summary>
    public static class Links
    {
        private static readonly System.Text.RegularExpressions.Regex LinkValue = new System.Text.RegularExpressions.Regex("<([^>]*)>([^,]*)", System.Text.RegularExpressions.RegexOptions.CultureInvariant);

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

        /// <summary>A URL from the API resolved against the base URL: absolute as is, "/path" on the base's origin, else after it.</summary>
        public static string Resolve(string baseUrl, string url)
        {
            if (url.StartsWith("http://", StringComparison.OrdinalIgnoreCase) || url.StartsWith("https://", StringComparison.OrdinalIgnoreCase))
            {
                return url;
            }

            if (url.StartsWith("/", StringComparison.Ordinal))
            {
                var schemeEnd = baseUrl.IndexOf("://", StringComparison.Ordinal);
                var originEnd = schemeEnd < 0 ? -1 : baseUrl.IndexOf('/', schemeEnd + 3);
                return (originEnd < 0 ? baseUrl : baseUrl.Substring(0, originEnd)) + url;
            }

            return baseUrl.TrimEnd('/') + "/" + url;
        }
    }

    // @end
}
