// sdkloom C# kit: JavaScript semantics that transpiled middleware relies on.

using System;
using System.Globalization;
using System.Linq;
using System.Text;
using System.Threading;

namespace Sdkloom.Runtime
{
    // @block       lang.js
    // @summary     String(value), Number(text), btoa(text), randomUUID(), hmacSha256Hex and hmacSha256Base64 (UTF-8 key and text), ===, /, **, the % remainder, error.message and JSON field reads with JavaScript's results, so transpiled middleware behaves like its TypeScript source.
    // @versions    >=3
    // @source      [1] https://tc39.es/ecma262/multipage/ecmascript-data-types-and-values.html#sec-numeric-types-number-tostring
    // @quote       [1] "The abstract operation Number::toString takes arguments x (a Number) and radix (an integer in the inclusive interval from 2 to 36) and returns a String."
    // @source      [2] https://tc39.es/ecma262/multipage/abstract-operations.html#sec-stringtonumber
    // @quote       [2] "The abstract operation StringToNumber specifies how to convert a String value to a Number value, using the following grammar."
    // @source      [3] https://tc39.es/ecma262/multipage/ecmascript-data-types-and-values.html#sec-numeric-types-number-remainder
    // @quote       [3] "The sign of the result is the sign of the dividend."
    // @source      [4] https://developer.mozilla.org/en-US/docs/Web/API/Window/btoa
    // @quote       [4] "The string contained a character that did not fit in a single byte."
    // @source      [5] https://learn.microsoft.com/en-us/dotnet/api/system.guid.newguid
    // @quote       [5] "Initializes a new instance of the Guid structure."
    // @retrieved   2026-12-05
    // @tests       tests/LangTests.cs
    // @requirement SDKL-XPILE-001

    /// <summary>JavaScript operations on JSON values, as transpiled middleware uses them.</summary>
    public static class Js
    {
        private static readonly ThreadLocal<Random> Generator = new ThreadLocal<Random>(() => new Random(Guid.NewGuid().GetHashCode()));

        /// <summary>String(value). null becomes "null", arrays join with commas, objects are "[object Object]".</summary>
        public static string Str(Json value)
        {
            switch (value.Kind)
            {
                case JsonKind.Null: return "null";
                case JsonKind.Bool: return value.AsBool() == true ? "true" : "false";
                case JsonKind.String: return value.AsString() ?? "";
                case JsonKind.Number:
                    var text = value.NumberString ?? "";
                    if (text.IndexOfAny(new[] { '.', 'e', 'E' }) < 0 && long.TryParse(text, NumberStyles.AllowLeadingSign, CultureInfo.InvariantCulture, out var integer))
                    {
                        return integer.ToString(CultureInfo.InvariantCulture);
                    }

                    return double.TryParse(text, NumberStyles.Float, CultureInfo.InvariantCulture, out var number) ? NumberText.Of(number) : text;
                case JsonKind.Array: return string.Join(",", value.Items.Select(item => item.IsNull ? "" : Str(item)));
                default: return "[object Object]";
            }
        }

        public static string Str(string value) => value;

        public static string Str(long value) => value.ToString(CultureInfo.InvariantCulture);

        public static string Str(double value) => NumberText.Of(value);

        public static string Str(bool value) => value ? "true" : "false";

        /// <summary>What String.prototype.trim removes: white space and line terminators, including no-break space and BOM.</summary>
        private static bool IsSpace(char c) =>
            c == 0x09 || c == 0x0A || c == 0x0B || c == 0x0C || c == 0x0D || c == 0x20 || c == 0xA0 || c == 0x1680 || (c >= 0x2000 && c <= 0x200A)
            || c == 0x2028 || c == 0x2029 || c == 0x202F || c == 0x205F || c == 0x3000 || c == 0xFEFF;

        private static bool AllDigits(string text) => text.All(c => c >= '0' && c <= '9');

        /// <summary>Number(text): trimmed, "" is 0, hex is allowed, anything else is NaN.</summary>
        public static double Number(string text)
        {
            var start = 0;
            var end = text.Length;
            while (start < end && IsSpace(text[start]))
            {
                start++;
            }

            while (end > start && IsSpace(text[end - 1]))
            {
                end--;
            }

            var trimmed = text.Substring(start, end - start);
            if (trimmed.Length == 0)
            {
                return 0;
            }

            if (trimmed.StartsWith("0x", StringComparison.OrdinalIgnoreCase))
            {
                var hex = trimmed.Substring(2);
                return hex.Length > 0 && hex.All(Uri.IsHexDigit) ? hex.Aggregate(0.0, (sum, digit) => (sum * 16) + Convert.ToInt32(digit.ToString(), 16)) : double.NaN;
            }

            switch (trimmed)
            {
                case "Infinity":
                case "+Infinity":
                    return double.PositiveInfinity;
                case "-Infinity":
                    return double.NegativeInfinity;
            }

            var body = trimmed.TrimStart('+', '-');
            if (trimmed.Length - body.Length > 1)
            {
                return double.NaN;
            }

            var e = body.IndexOfAny(new[] { 'e', 'E' });
            var mantissa = e < 0 ? body : body.Substring(0, e);
            var exponent = e < 0 ? null : body.Substring(e + 1).TrimStart('+', '-');
            var exponentOk = exponent == null || (exponent.Length > 0 && AllDigits(exponent) && body.Length - e - 1 - exponent.Length <= 1);
            var dot = mantissa.IndexOf('.');
            var whole = dot < 0 ? mantissa : mantissa.Substring(0, dot);
            var fraction = dot < 0 ? "" : mantissa.Substring(dot + 1);
            var mantissaOk = (whole.Length > 0 || fraction.Length > 0) && AllDigits(whole) && AllDigits(fraction);
            return mantissaOk && exponentOk && double.TryParse(trimmed, NumberStyles.Float, CultureInfo.InvariantCulture, out var result) ? result : double.NaN;
        }

        public static double Number(Json value) => value.Kind == JsonKind.String ? Number(value.AsString() ?? "") : value.AsDouble() ?? (value.Kind == JsonKind.Bool ? (value.AsBool() == true ? 1 : 0) : value.IsNull ? 0 : double.NaN);

        /// <summary>Math.random(): a number in [0, 1); good enough for jitter, not for secrets.</summary>
        public static double Random() => Generator.Value!.NextDouble();

        /// <summary>a % b for integers: the result takes the sign of the dividend; % 0 fails.</summary>
        public static long Rem(long left, long right) => right == 0 ? throw new SdkException("division by zero") : right == -1 ? 0 : left % right;

        /// <summary>btoa(text): Base64 of a string whose characters each fit in one byte.</summary>
        public static string Btoa(string text)
        {
            if (text.Any(c => c > 0xFF))
            {
                throw new SdkException("InvalidCharacterError: the string contains a character that does not fit in a single byte");
            }

            return Convert.ToBase64String(text.Select(c => (byte)c).ToArray());
        }

        /// <summary>left === right on JSON values: numbers compare by value, booleans never equal numbers, null equals null.</summary>
        public static bool Same(Json left, Json right) =>
            left.Kind == JsonKind.Number && right.Kind == JsonKind.Number ? left.AsDouble() == right.AsDouble() : left.Equals(right);

        /// <summary>left / right with IEEE results.</summary>
        public static double Div(double left, double right) => left / right;

        /// <summary>base ** exponent as JavaScript computes it.</summary>
        public static double Pow(double value, double exponent) =>
            double.IsNaN(exponent) || (Math.Abs(value) == 1 && double.IsInfinity(exponent)) ? double.NaN : Math.Pow(value, exponent);

        /// <summary>value.name for a JSON value: a missing field is null; reading from null fails like JavaScript.</summary>
        public static Json Get(Json value, string name)
        {
            if (value.IsNull)
            {
                throw new SdkException("Cannot read properties of null (reading '" + name + "')");
            }

            return value.Get(name) ?? Json.Null;
        }

        /// <summary>error.message.</summary>
        public static string Message(Exception error) => error.Message;

        private static SdkException TypeError(string expected, Json value) => new SdkException("TypeError: expected " + expected + ", got " + value.ToJsonString());

        /// <summary>A value that must be an integer (a config field, a JSON number).</summary>
        public static long ToLong(Json value) => value.AsLong() ?? throw TypeError("an integer", value);

        public static double ToDouble(Json value) => value.AsDouble() ?? throw TypeError("a number", value);

        public static string ToStr(Json value) => value.AsString() ?? throw TypeError("a string", value);

        public static bool ToBool(Json value) => value.AsBool() ?? throw TypeError("a boolean", value);

        /// <summary>A value that must be a JSON object.</summary>
        public static Json ToObject(Json value) => value.Kind == JsonKind.Object ? value : throw TypeError("an object", value);

        /// <summary>for (const item of list).</summary>
        public static System.Collections.Generic.IReadOnlyList<Json> ToList(Json value)
        {
            if (value.IsNull)
            {
                throw new SdkException("TypeError: null is not iterable");
            }

            return value.Kind == JsonKind.Array ? value.Items : throw TypeError("an array", value);
        }

        /// <summary>A UTF-8 string as bytes, for request bodies.</summary>
        public static byte[] Utf8(string text) => Encoding.UTF8.GetBytes(text);

        /// <summary>randomUUID(): a random version 4 UUID in lower case.</summary>
        public static string RandomUuid() => Guid.NewGuid().ToString("D", CultureInfo.InvariantCulture);

        private static byte[] HmacSha256(string key, string text)
        {
            using var hmac = new System.Security.Cryptography.HMACSHA256(Encoding.UTF8.GetBytes(key));
            return hmac.ComputeHash(Encoding.UTF8.GetBytes(text));
        }

        /// <summary>hmacSha256Hex(key, text): HMAC-SHA256 of UTF-8 text with a UTF-8 key, in lower-case hex.</summary>
        public static string HmacSha256Hex(string key, string text) =>
            string.Concat(HmacSha256(key, text).Select(value => value.ToString("x2", CultureInfo.InvariantCulture)));

        /// <summary>hmacSha256Base64(key, text): HMAC-SHA256 of UTF-8 text with a UTF-8 key, in Base64.</summary>
        public static string HmacSha256Base64(string key, string text) => Convert.ToBase64String(HmacSha256(key, text));
    }

    // @end
}
