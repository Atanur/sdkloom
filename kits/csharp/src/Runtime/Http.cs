// sdkloom C# kit: HTTP request and response values, URL building.

using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Text;

namespace Sdkloom.Runtime
{
    // @block       http.request
    // @summary     An immutable HTTP request whose header names are matched case-insensitively; its With methods return changed copies. Its body is bytes or a stream (BodyStream) that the transport reads as it sends, never collected in memory.
    // @versions    >=3
    // @source      [1] https://www.rfc-editor.org/rfc/rfc9110#section-5.1
    // @quote       [1] "Field names are case-insensitive"
    // @source      [2] https://learn.microsoft.com/en-us/dotnet/api/system.io.stream
    // @quote       [2] "Provides a generic view of a sequence of bytes."
    // @retrieved   2026-12-11
    // @tests       tests/HttpTests.cs
    // @tests       tests/TransportTests.cs
    // @requirement SDKL-HTTP-001
    // @requirement SDKL-HTTP-014

    /// <summary>What the kit and generated models write in place of a secret: header values that are credentials, and t.secret() fields.</summary>
    public static class Redaction
    {
        public const string Redacted = "[REDACTED]";

        /// <summary>True for Authorization, Cookie, Set-Cookie, Proxy-Authorization and X-Api-Key, in any case.</summary>
        public static bool IsSensitiveHeader(string name) =>
            string.Equals(name, "authorization", StringComparison.OrdinalIgnoreCase)
            || string.Equals(name, "cookie", StringComparison.OrdinalIgnoreCase)
            || string.Equals(name, "set-cookie", StringComparison.OrdinalIgnoreCase)
            || string.Equals(name, "proxy-authorization", StringComparison.OrdinalIgnoreCase)
            || string.Equals(name, "x-api-key", StringComparison.OrdinalIgnoreCase);

        /// <summary>The headers as text, name: value, with the value of every credential header replaced by [REDACTED].</summary>
        public static string DescribeHeaders(IEnumerable<KeyValuePair<string, string>> headers) =>
            "[" + string.Join(", ", headers.Select(header => header.Key + ": " + (IsSensitiveHeader(header.Key) ? Redacted : header.Value))) + "]";

        /// <summary>A secret field's value for ToString: [REDACTED] when it has a value, "null" when it has none.</summary>
        public static string Secret(object? value) => value == null ? "null" : Redacted;

        /// <summary>Name { Field = value, ... } for the ToString of a generated model or Options class.</summary>
        public static string Describe(string name, params (string Name, object? Value)[] fields) =>
            name + " { " + string.Join(", ", fields.Select(field => field.Name + " = " + (field.Value == null ? "null" : field.Value.ToString()))) + " }";
    }

    /// <summary>
    /// An HTTP request. Headers keep their order; WithHeader replaces any value the header had. The body is Body (bytes) or
    /// BodyStream (a stream the transport reads as it sends; a stream that cannot seek is sent once).
    /// </summary>
    public sealed class HttpRequest
    {
        public HttpRequest(string method, string url, IReadOnlyList<KeyValuePair<string, string>>? headers = null, byte[]? body = null, System.IO.Stream? bodyStream = null)
        {
            Method = method;
            Url = url;
            Headers = headers ?? Array.Empty<KeyValuePair<string, string>>();
            Body = bodyStream == null ? body : null;
            BodyStream = bodyStream;
        }

        public string Method { get; }

        public string Url { get; }

        public IReadOnlyList<KeyValuePair<string, string>> Headers { get; }

        /// <summary>The body as bytes; null without one or when the body is a stream.</summary>
        public byte[]? Body { get; }

        /// <summary>A streamed body, read by the transport as it sends it; null when the body is bytes or absent.</summary>
        public System.IO.Stream? BodyStream { get; }

        public string? Header(string name) => HeaderList.Find(Headers, name);

        public HttpRequest WithHeader(string name, string value) =>
            new HttpRequest(Method, Url, HeaderList.Without(Headers, name).Append(new KeyValuePair<string, string>(name, value)).ToArray(), Body, BodyStream);

        public HttpRequest WithoutHeader(string name) => new HttpRequest(Method, Url, HeaderList.Without(Headers, name).ToArray(), Body, BodyStream);

        public HttpRequest WithUrl(string url) => new HttpRequest(Method, url, Headers, Body, BodyStream);

        /// <summary>A copy with these bytes as the body, replacing any streamed body.</summary>
        public HttpRequest WithBody(byte[]? body) => new HttpRequest(Method, Url, Headers, body);

        /// <summary>A copy whose body is read from this stream as it is sent, replacing any bytes body.</summary>
        public HttpRequest WithBodyStream(System.IO.Stream? body) => new HttpRequest(Method, Url, Headers, null, body);

        /// <summary>The body as UTF-8 text; empty without a body. A streamed body cannot be read without consuming it, so it fails.</summary>
        public string Text() =>
            BodyStream != null ? throw new InvalidOperationException("the request body is a stream; it cannot be read as text") : Body == null ? "" : Encoding.UTF8.GetString(Body);

        /// <summary>The method, URL and headers with credentials hidden, and the size of the body, never its bytes.</summary>
        public override string ToString() => "HttpRequest { Method = " + Method + ", Url = " + Url + ", Headers = " + Redaction.DescribeHeaders(Headers) + ", Body = " + (BodyStream != null ? "a stream" : (Body == null ? 0 : Body.Length).ToString(CultureInfo.InvariantCulture) + " bytes") + " }";
    }

    internal static class HeaderList
    {
        public static string? Find(IEnumerable<KeyValuePair<string, string>> headers, string name) =>
            headers.Where(header => string.Equals(header.Key, name, StringComparison.OrdinalIgnoreCase)).Select(header => header.Value).FirstOrDefault();

        public static IEnumerable<KeyValuePair<string, string>> Without(IEnumerable<KeyValuePair<string, string>> headers, string name) =>
            headers.Where(header => !string.Equals(header.Key, name, StringComparison.OrdinalIgnoreCase));
    }

    // @end

    // @block       http.response
    // @summary     A received HTTP response whose body can be read as bytes, text or JSON any number of times, or as a stream as it arrives when the transport streamed it (an event stream or a stream result). BodyStreams.ReadAll reads a stream whole, for tests and small bodies.
    // @versions    >=3
    // @source      [1] https://www.rfc-editor.org/rfc/rfc9110#section-15
    // @quote       [1] "The status code of a response is a three-digit integer code that describes the result of the request and the semantics of the response, including whether the request was successful and what content is enclosed (if any)."
    // @retrieved   2026-12-05
    // @tests       tests/HttpTests.cs
    // @requirement SDKL-HTTP-003

    /// <summary>
    /// A received HTTP response; Body holds all of it, except for a streamed response (an event stream or a stream
    /// result), whose Body is empty and whose bytes are read from Stream as they arrive.
    /// </summary>
    public sealed class HttpResponse
    {
        public HttpResponse(int status, IReadOnlyList<KeyValuePair<string, string>>? headers = null, byte[]? body = null, System.IO.Stream? stream = null)
        {
            Status = status;
            Headers = headers ?? Array.Empty<KeyValuePair<string, string>>();
            Body = body ?? Array.Empty<byte>();
            Stream = stream;
        }

        /// <summary>The body of a streamed response, read once as it arrives; null when Body holds it.</summary>
        public System.IO.Stream? Stream { get; }

        /// <summary>The body as it arrives: Stream for a streamed response, else the buffered Body.</summary>
        public System.IO.Stream OpenBody() => Stream ?? new System.IO.MemoryStream(Body, false);

        public int Status { get; }

        public IReadOnlyList<KeyValuePair<string, string>> Headers { get; }

        public byte[] Body { get; }

        public string? Header(string name) => HeaderList.Find(Headers, name);

        /// <summary>The body as UTF-8 text without a byte order mark; invalid bytes become U+FFFD.</summary>
        public string Text()
        {
            var text = Encoding.UTF8.GetString(Body);
            return text.Length > 0 && text[0] == '\uFEFF' ? text.Substring(1) : text;
        }

        /// <summary>The body as JSON; an empty body is null.</summary>
        public Json Json()
        {
            var text = Text();
            return string.IsNullOrWhiteSpace(text) ? Runtime.Json.Null : Runtime.Json.Parse(text);
        }

        /// <summary>The status and headers with credentials hidden, and the size of the body, never its bytes.</summary>
        public override string ToString() => "HttpResponse { Status = " + Status.ToString(CultureInfo.InvariantCulture) + ", Headers = " + Redaction.DescribeHeaders(Headers) + ", Body = " + Body.Length.ToString(CultureInfo.InvariantCulture) + " bytes }";
    }

    /// <summary>Helpers for stream bodies.</summary>
    public static class BodyStreams
    {
        /// <summary>Reads the rest of a stream into bytes, leaving it open: for tests and bodies known to be small.</summary>
        public static byte[] ReadAll(System.IO.Stream stream)
        {
            using var copy = new System.IO.MemoryStream();
            stream.CopyTo(copy);
            return copy.ToArray();
        }
    }

    // @end

    // @block       http.url
    // @summary     Builds a request URL: percent-encodes path parameters like encodeURIComponent and appends query parameters in order as browsers encode forms, like the TypeScript kit. A path parameter of "." or ".." is refused with an ArgumentError: URL parsers read it as a step up the path, even percent-encoded. A {+name} placeholder (RFC 6570 reserved expansion, limited to "/") takes a value that spans segments, each encoded on its own.
    // @versions    >=3
    // @source      [1] https://www.rfc-editor.org/rfc/rfc3986#section-2.1
    // @quote       [1] "A percent-encoding mechanism is used to represent a data octet in a component when that octet's corresponding character is outside the allowed set or is being used as a delimiter of, or within, the component."
    // @source      [2] https://url.spec.whatwg.org/#application-x-www-form-urlencoded-percent-encode-set
    // @quote       [2] "The application/x-www-form-urlencoded percent-encode set contains all code points, except the ASCII alphanumeric, U+002A (*), U+002D (-), U+002E (.), and U+005F (_)."
    // @source      [3] https://www.rfc-editor.org/rfc/rfc3986#section-3.3
    // @quote       [3] "also known as dot-segments, are defined for relative reference within the path name hierarchy."
    // @source      [4] https://www.rfc-editor.org/rfc/rfc6570#section-3.2.3
    // @quote       [4] "is identical to simple string expansion except that the substituted values may also contain pct-encoded triplets and characters in the reserved set."
    // @retrieved   2026-12-05
    // @tests       tests/HttpTests.cs
    // @requirement SDKL-HTTP-002

    /// <summary>URL building shared by every generated client.</summary>
    public static class Url
    {
        private static bool IsAlphanumeric(byte b) => (b >= '0' && b <= '9') || (b >= 'A' && b <= 'Z') || (b >= 'a' && b <= 'z');

        private static string Percent(string text, string keep, bool spaceAsPlus)
        {
            var output = new StringBuilder();
            foreach (var b in Encoding.UTF8.GetBytes(text))
            {
                if (b == ' ' && spaceAsPlus)
                {
                    output.Append('+');
                }
                else if (IsAlphanumeric(b) || keep.IndexOf((char)b) >= 0)
                {
                    output.Append((char)b);
                }
                else
                {
                    output.Append('%').Append(b.ToString("X2", CultureInfo.InvariantCulture));
                }
            }

            return output.ToString();
        }

        /// <summary>encodeURIComponent: letters, digits and - _ . ! ~ * ' ( ) stay.</summary>
        public static string PathSegment(string text) => Percent(text, "-_.!~*'()", false);

        /// <summary>
        /// A path parameter as one encoded segment. "." and ".." are refused: URL parsers (System.Uri among them) treat
        /// them, even percent-encoded, as steps up the path, so the request would reach another resource.
        /// </summary>
        public static string PathParameter(string name, string text) =>
            text == "." || text == ".." ? throw new SdkArgumentException("path parameter " + name + " cannot be \"" + text + "\": a URL would read it as a step up the path") : PathSegment(text);

        /// <summary>application/x-www-form-urlencoded: space is "+", "*" - . _ stay, everything else is encoded.</summary>
        public static string Form(string text) => Percent(text, "*-._", true);

        /// <summary>A parameter value as text, like the other kits: true/false, 2 (not 2.0), 1e-7.</summary>
        public static string Scalar(Json value) => Js.Str(value);

        /// <summary>
        /// Joins base and template, fills {name} from path (absent names fail) and appends the query; null values are left
        /// out and arrays repeat the name.
        /// </summary>
        public static string Build(string baseUrl, string template, IReadOnlyList<KeyValuePair<string, Json>> path, IReadOnlyList<KeyValuePair<string, Json>> query)
        {
            var filled = new StringBuilder();
            var rest = template;
            for (var start = rest.IndexOf('{'); start >= 0; start = rest.IndexOf('{'))
            {
                var end = rest.IndexOf('}', start);
                if (end < 0)
                {
                    throw new SdkException("invalid path template " + template);
                }

                filled.Append(rest, 0, start);
                // {+name} (RFC 6570 reserved expansion, limited to "/"): the value may span segments, each encoded on its own.
                var placeholder = rest.Substring(start + 1, end - start - 1);
                var reserved = placeholder.StartsWith("+", StringComparison.Ordinal);
                var name = reserved ? placeholder.Substring(1) : placeholder;
                var found = path.Where(entry => entry.Key == name).Select(entry => entry.Value).FirstOrDefault() ?? throw new SdkArgumentException("missing path parameter " + name);
                var text = Scalar(found);
                filled.Append(reserved ? string.Join("/", text.Split('/').Select(segment => PathParameter(name, segment))) : PathParameter(name, text));
                rest = rest.Substring(end + 1);
            }

            filled.Append(rest);
            var pairs = new List<string>();
            foreach (var entry in query)
            {
                var items = entry.Value.IsNull ? Enumerable.Empty<Json>() : entry.Value.Kind == JsonKind.Array ? entry.Value.Items : new[] { entry.Value };
                pairs.AddRange(items.Select(item => Form(entry.Key) + "=" + Form(Scalar(item))));
            }

            var url = baseUrl.TrimEnd('/') + filled;
            return pairs.Count == 0 ? url : url + "?" + string.Join("&", pairs);
        }
    }

    // @end
}
