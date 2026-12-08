// sdkloom C# kit: typed response headers.

using System;
using System.Globalization;
using System.Text.RegularExpressions;

namespace Sdkloom.Runtime
{
    // @block       http.response-headers
    // @summary     Reads a response header an operation declares: matched case-insensitively, converted to the declared type (text, integer, number, bool or decimal), null when an optional one is not sent; a required header that is missing or does not convert is a DecodeException.
    // @versions    >=3
    // @source      [1] https://www.rfc-editor.org/rfc/rfc9110#section-5.1
    // @quote       [1] "Field names are case-insensitive"
    // @retrieved   2026-12-08
    // @tests       tests/ResponseHeadersTests.cs
    // @requirement SDKL-HTTP-012

    /// <summary>Reads the typed response headers an operation declares.</summary>
    public static class ResponseHeaders
    {
        private static string? Find(HttpResponse response, string wire, bool optional)
        {
            var text = response.Header(wire);
            if (text == null && !optional)
            {
                throw new DecodeException("header " + wire, "the response has no such header");
            }

            return text;
        }

        private static DecodeException Mismatch(string wire, string expected, string text) =>
            new DecodeException("header " + wire, "expected " + expected + ", got \"" + text + "\"");

        /// <summary>A required text header.</summary>
        public static string Text(HttpResponse response, string wire) => Find(response, wire, false)!;

        /// <summary>An optional text header; null when the response lacks it.</summary>
        public static string? OptionalText(HttpResponse response, string wire) => Find(response, wire, true);

        /// <summary>A required header holding a whole number that fits 64 bits.</summary>
        public static long Integer(HttpResponse response, string wire)
        {
            var text = Find(response, wire, false)!;
            return long.TryParse(text, NumberStyles.AllowLeadingSign, CultureInfo.InvariantCulture, out var value) ? value : throw Mismatch(wire, "an integer", text);
        }

        public static long? OptionalInteger(HttpResponse response, string wire) => response.Header(wire) == null ? (long?)null : Integer(response, wire);

        /// <summary>A required header holding a number.</summary>
        public static double Number(HttpResponse response, string wire)
        {
            var text = Find(response, wire, false)!;
            return double.TryParse(text.Trim(), NumberStyles.Float, CultureInfo.InvariantCulture, out var value) ? value : throw Mismatch(wire, "a number", text);
        }

        public static double? OptionalNumber(HttpResponse response, string wire) => response.Header(wire) == null ? (double?)null : Number(response, wire);

        /// <summary>A required header that is true or false.</summary>
        public static bool Bool(HttpResponse response, string wire)
        {
            var text = Find(response, wire, false)!;
            return text == "true" ? true : text == "false" ? false : throw Mismatch(wire, "true or false", text);
        }

        public static bool? OptionalBool(HttpResponse response, string wire) => response.Header(wire) == null ? (bool?)null : Bool(response, wire);

        /// <summary>A required header holding a decimal such as 10.50.</summary>
        public static decimal Decimal(HttpResponse response, string wire)
        {
            var text = Find(response, wire, false)!;
            return Regex.IsMatch(text, @"^-?\d+(\.\d+)?$") && decimal.TryParse(text, NumberStyles.Number, CultureInfo.InvariantCulture, out var value) ? value : throw Mismatch(wire, "a decimal", text);
        }

        public static decimal? OptionalDecimal(HttpResponse response, string wire) => response.Header(wire) == null ? (decimal?)null : Decimal(response, wire);
    }

    // @end
}
