// sdkloom C# kit: following redirects.

using System;
using System.Linq;
using System.Threading.Tasks;

namespace Sdkloom.Runtime
{
    // @block       client.redirect
    // @summary     Follows 301, 302, 303, 307 and 308 responses that have a Location, up to MaxRedirects (default 5; 0 follows none) per attempt: Location is resolved against the request URL, an https request is never redirected to http, 303 (and 301 or 302 for a method other than GET or HEAD) becomes a GET without a body and loses Content-Type and Content-Length, 307 and 308 keep method and body, and Authorization, Cookie and Proxy-Authorization are dropped for good once the origin (scheme, host, port) changes. At the limit the last 3xx is the response.
    // @versions    >=3
    // @source      [1] https://www.rfc-editor.org/rfc/rfc9110#section-15.4
    // @quote       [1] "The 3xx (Redirection) class of status code indicates that further action needs to be taken by the user agent in order to fulfill the request."
    // @source      [2] https://www.rfc-editor.org/rfc/rfc9110#section-15.4
    // @quote       [2] "this includes but is not limited to Authorization and Cookie"
    // @retrieved   2026-12-11
    // @tests       tests/RedirectTests.cs
    // @requirement SDKL-HTTP-014

    /// <summary>Follows redirects on top of a transport that never does.</summary>
    public static class Redirects
    {
        /// <summary>The number of redirects followed in one attempt unless the client says otherwise.</summary>
        public const int DefaultMaxRedirects = 5;

        private const int MovedPermanently = 301;
        private const int Found = 302;
        private const int SeeOther = 303;
        private const int TemporaryRedirect = 307;
        private const int PermanentRedirect = 308;
        private static readonly string[] CredentialHeaders = { "authorization", "cookie", "proxy-authorization" };

        /// <summary>True for 301, 302, 303, 307 and 308.</summary>
        public static bool IsRedirect(int status) =>
            status == MovedPermanently || status == Found || status == SeeOther || status == TemporaryRedirect || status == PermanentRedirect;

        /// <summary>Sends the request and follows the redirects it gets; returns the first response that is not followed.</summary>
        public static async Task<HttpResponse> Follow(int maxRedirects, HttpRequest request, Next send)
        {
            var current = request;
            for (var followed = 0; ; followed++)
            {
                var response = await send(current).ConfigureAwait(false);
                if (followed >= maxRedirects || !IsRedirect(response.Status))
                {
                    return response;
                }

                var next = Target(current, response);
                if (next == null)
                {
                    return response;
                }

                current = next;
            }
        }

        /// <summary>The request a redirect response asks for; null when it is not to be followed (no usable Location, or https to http).</summary>
        private static HttpRequest? Target(HttpRequest current, HttpResponse response)
        {
            var location = response.Header("location");
            if (string.IsNullOrWhiteSpace(location) || !Uri.TryCreate(current.Url, UriKind.Absolute, out var origin) || !Uri.TryCreate(origin, location!.Trim(), out var to))
            {
                return null;
            }

            var secure = origin.Scheme == Uri.UriSchemeHttps;
            if ((to.Scheme != Uri.UriSchemeHttp && to.Scheme != Uri.UriSchemeHttps) || (secure && to.Scheme == Uri.UriSchemeHttp))
            {
                return null;
            }

            var next = current.WithUrl(to.GetLeftPart(UriPartial.Query));
            var method = current.Method.ToUpperInvariant();
            if (response.Status == SeeOther || ((response.Status == MovedPermanently || response.Status == Found) && method != "GET" && method != "HEAD"))
            {
                // A HEAD stays a HEAD: it still asks for no body.
                next = new HttpRequest(method == "HEAD" ? "HEAD" : "GET", next.Url, HeaderList.Without(HeaderList.Without(next.Headers, "content-type"), "content-length").ToArray(), null);
            }

            return SameOrigin(origin, to) ? next : CredentialHeaders.Aggregate(next, (request, name) => request.WithoutHeader(name));
        }

        private static bool SameOrigin(Uri a, Uri b) =>
            string.Equals(a.Scheme, b.Scheme, StringComparison.OrdinalIgnoreCase) && string.Equals(a.Host, b.Host, StringComparison.OrdinalIgnoreCase) && a.Port == b.Port;
    }

    // @end
}
