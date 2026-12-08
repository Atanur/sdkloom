// @requirement SDKL-HTTP-012
using System.Collections.Generic;

namespace Sdkloom.Runtime.Tests
{
    public static class ResponseHeadersTests
    {
        private static HttpResponse Response(params (string Name, string Value)[] headers) =>
            new HttpResponse(200, new List<KeyValuePair<string, string>>(System.Linq.Enumerable.Select(headers, header => new KeyValuePair<string, string>(header.Name, header.Value))));

        public static void ConvertsHeadersCaseInsensitively()
        {
            var response = Response(("ETag", "\"v1\""), ("X-RateLimit-Remaining", "41"), ("x-ratio", "0.5"), ("x-cached", "true"), ("x-price", "10.50"));

            Check.Equal("\"v1\"", ResponseHeaders.Text(response, "etag"));
            Check.Equal("\"v1\"", ResponseHeaders.OptionalText(response, "etag"));
            Check.Equal(41L, ResponseHeaders.Integer(response, "X-RATELIMIT-REMAINING"));
            Check.Equal(41L, ResponseHeaders.OptionalInteger(response, "x-ratelimit-remaining"));
            Check.Equal(0.5, ResponseHeaders.Number(response, "x-ratio"));
            Check.Equal(0.5, ResponseHeaders.OptionalNumber(response, "x-ratio"));
            Check.Equal(true, ResponseHeaders.Bool(response, "x-cached"));
            Check.Equal(true, ResponseHeaders.OptionalBool(response, "x-cached"));
            Check.Equal(10.50m, ResponseHeaders.Decimal(response, "x-price"));
            Check.Equal(10.50m, ResponseHeaders.OptionalDecimal(response, "x-price"));
        }

        public static void AnAbsentOptionalHeaderIsNullAndARequiredOneIsADecodeException()
        {
            var response = Response();

            Check.Equal(null, ResponseHeaders.OptionalText(response, "x-left"));
            Check.Equal(null, ResponseHeaders.OptionalInteger(response, "x-left"));
            Check.Equal(null, ResponseHeaders.OptionalNumber(response, "x-left"));
            Check.Equal(null, ResponseHeaders.OptionalBool(response, "x-left"));
            Check.Equal(null, ResponseHeaders.OptionalDecimal(response, "x-left"));
            Check.Equal("header x-left: the response has no such header", Check.Throws<DecodeException>(() => ResponseHeaders.Integer(response, "x-left")).Message);
        }

        public static void TextThatDoesNotConvertIsADecodeException()
        {
            Check.Throws<DecodeException>(() => ResponseHeaders.Integer(Response(("h", "many")), "h"));
            Check.Throws<DecodeException>(() => ResponseHeaders.Number(Response(("h", "fast")), "h"));
            Check.Throws<DecodeException>(() => ResponseHeaders.Bool(Response(("h", "yes")), "h"));
            Check.Throws<DecodeException>(() => ResponseHeaders.Decimal(Response(("h", "ten")), "h"));
        }
    }
}
