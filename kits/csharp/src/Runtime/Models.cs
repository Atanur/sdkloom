// sdkloom C# kit: decoding JSON into typed values and writing them back.

using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;

namespace Sdkloom.Runtime
{
    // @block       models.decode
    // @summary     Checks decoded JSON against the expected type; keeps object fields and enum values it does not know. Absent optional fields and null nullable ones are null; a field both optional and nullable is a Maybe that tells absent from null. Null for an optional field that cannot be null reads as absent: many servers send null for a field they leave out.
    // @versions    >=3
    // @source      [1] https://www.rfc-editor.org/rfc/rfc8259#section-4
    // @quote       [1] "An object structure is represented as a pair of curly brackets surrounding zero or more name/value pairs (or members)."
    // @source      [2] https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/builtin-types/floating-point-numeric-types
    // @quote       [2] "The decimal type is appropriate when the required degree of precision is determined by the number of digits to the right of the decimal point."
    // @retrieved   2026-12-05
    // @tests       tests/JsonTests.cs
    // @requirement SDKL-JSON-001
    // @requirement SDKL-JSON-002
    // @requirement SDKL-JSON-003

    /// <summary>A value that may be absent: tells an absent field from one that is null.</summary>
    public readonly struct Maybe<T>
    {
        public Maybe(T value)
        {
            IsSet = true;
            Value = value;
        }

        public bool IsSet { get; }

        public T Value { get; }

        public static implicit operator Maybe<T>(T value) => new Maybe<T>(value);
    }

    /// <summary>Decoders: each checks one JSON value at a path such as "$.items[0]" and fails with a DecodeException.</summary>
    public static partial class Decode
    {
        private static string Describe(Json value)
        {
            switch (value.Kind)
            {
                case JsonKind.Null: return "null";
                case JsonKind.Bool: return "boolean " + value.ToJsonString();
                case JsonKind.String: return "string " + value.ToJsonString();
                case JsonKind.Number: return "number " + value.ToJsonString();
                case JsonKind.Array: return "array";
                default: return "object";
            }
        }

        private static DecodeException Mismatch(string path, string expected, Json value) => new DecodeException(path, "expected " + expected + ", got " + Describe(value));

        /// <summary>The error for a value whose JSON kind is none of a oneOf's variants; kinds are named like JSON does ("string", "array").</summary>
        public static DecodeException OneOfMismatch(string path, string[] kinds, Json value) => Mismatch(path, "a value of one of these JSON kinds: " + string.Join(", ", kinds), value);

        public static Json Object(Json value, string path) => value.Kind == JsonKind.Object ? value : throw Mismatch(path, "an object", value);

        public static string String(Json value, string path) => value.AsString() ?? throw Mismatch(path, "a string", value);

        /// <summary>Any string, so a value the server adds later does not break the SDK.</summary>
        public static string Enum(Json value, string path, params string[] known) => value.AsString() ?? throw Mismatch(path, "one of " + string.Join(", ", known), value);

        public static bool Boolean(Json value, string path) => value.AsBool() ?? throw Mismatch(path, "a boolean", value);

        public static double Number(Json value, string path) => value.AsDouble() ?? throw Mismatch(path, "a number", value);

        /// <summary>A number without a fraction (2.0 included) that fits in 64 bits.</summary>
        public static long Integer(Json value, string path) => value.AsLong() ?? throw Mismatch(path, "an integer", value);

        private static bool IsDecimalText(string text)
        {
            var digits = text.StartsWith("-", StringComparison.Ordinal) ? text.Substring(1) : text;
            var parts = digits.Split('.');
            return parts.Length <= 2 && parts.All(part => part.Length > 0 && part.All(c => c >= '0' && c <= '9'));
        }

        /// <summary>
        /// A decimal string ("10.50") or a JSON number; the scale is kept ("10.50" stays 10.50m). A value System.Decimal
        /// cannot hold exactly (more than 28 significant digits, or too small) fails instead of being rounded.
        /// </summary>
        public static decimal Decimal(Json value, string path)
        {
            var text = value.Kind == JsonKind.String && IsDecimalText(value.AsString() ?? "") ? value.AsString() : value.NumberString;
            if (text != null && decimal.TryParse(text, NumberStyles.Float, CultureInfo.InvariantCulture, out var result))
            {
                if (SignificantDigits(result.ToString(CultureInfo.InvariantCulture)) == SignificantDigits(text))
                {
                    return result;
                }

                throw Mismatch(path, "a decimal with at most 28 significant digits", value);
            }

            throw Mismatch(path, "a decimal", value);
        }

        /// <summary>The digits that carry the value: "-001.2300e2" → "123" (sign, point, exponent, outer zeros dropped).</summary>
        private static string SignificantDigits(string text)
        {
            var mantissa = text.Split('e', 'E')[0];
            return new string(mantissa.Where(char.IsDigit).ToArray()).Trim('0');
        }

        public static IReadOnlyList<T> List<T>(Json value, string path, Func<Json, string, T> item)
        {
            if (value.Kind != JsonKind.Array)
            {
                throw Mismatch(path, "an array", value);
            }

            return value.Items.Select((entry, index) => item(entry, path + "[" + index.ToString(CultureInfo.InvariantCulture) + "]")).ToArray();
        }

        public static IReadOnlyDictionary<string, T> Map<T>(Json value, string path, Func<Json, string, T> item)
        {
            var result = new Dictionary<string, T>();
            foreach (var field in Object(value, path).Fields)
            {
                result[field.Key] = item(field.Value, path + "." + field.Key);
            }

            return result;
        }

        /// <summary>null as null, anything else decoded; for reference types.</summary>
        public static Func<Json, string, T?> NullableRef<T>(Func<Json, string, T> item)
            where T : class => (value, path) => value.IsNull ? null : item(value, path);

        /// <summary>null as null, anything else decoded; for value types.</summary>
        public static Func<Json, string, T?> NullableValue<T>(Func<Json, string, T> item)
            where T : struct => (value, path) => value.IsNull ? (T?)null : item(value, path);

        /// <summary>A field that must be present.</summary>
        public static T Required<T>(Json obj, string name, string path, Func<Json, string, T> decode)
        {
            var at = path + "." + name;
            var value = obj.Get(name) ?? throw new DecodeException(at, "is required");
            return decode(value, at);
        }

        /// <summary>
        /// A field that may be absent; absent is null. Many servers send null for a field they leave out, so null reads
        /// as absent too. For reference types.
        /// </summary>
        public static T? OptionalRef<T>(Json obj, string name, string path, Func<Json, string, T> decode)
            where T : class
        {
            var value = obj.Get(name);
            return value == null || value.IsNull ? null : decode(value, path + "." + name);
        }

        /// <summary>A field that may be absent; absent and null are null. For value types.</summary>
        public static T? OptionalValue<T>(Json obj, string name, string path, Func<Json, string, T> decode)
            where T : struct
        {
            var value = obj.Get(name);
            return value == null || value.IsNull ? (T?)null : decode(value, path + "." + name);
        }

        /// <summary>A field that may be absent and may be null: absent is a Maybe without a value.</summary>
        public static Maybe<T> Optional<T>(Json obj, string name, string path, Func<Json, string, T> decode)
        {
            var value = obj.Get(name);
            return value == null ? default : new Maybe<T>(decode(value, path + "." + name));
        }

        /// <summary>The fields the SDK does not know, kept so they can be sent back unchanged.</summary>
        public static IReadOnlyList<KeyValuePair<string, Json>> Extra(Json obj, params string[] known) =>
            obj.Fields.Where(field => Array.IndexOf(known, field.Key) < 0).ToArray();
    }

    // @end

    // @block       models.encode
    // @summary     The JSON form of typed values: models implement IToJson, decimals become strings with their scale, null is null, numbers are written like JavaScript.
    // @versions    >=3
    // @source      [1] https://learn.microsoft.com/en-us/dotnet/api/system.globalization.cultureinfo.invariantculture
    // @quote       [1] "The invariant culture is culture-insensitive; it's associated with the English language but not with any country/region."
    // @retrieved   2026-12-05
    // @tests       tests/JsonTests.cs
    // @requirement SDKL-JSON-004

    /// <summary>The JSON form of a value; every generated model implements it.</summary>
    public interface IToJson
    {
        Json ToJson();
    }

    /// <summary>Encoders for values that are not models.</summary>
    public static partial class Encode
    {
        public static Json Decimal(decimal value) => Json.Str(value.ToString(CultureInfo.InvariantCulture));

        public static Json List<T>(IEnumerable<T> items, Func<T, Json> item) => Json.Array(items.Select(item));

        public static Json Map<T>(IEnumerable<KeyValuePair<string, T>> fields, Func<T, Json> item) =>
            Json.Object(fields.Select(field => new KeyValuePair<string, Json>(field.Key, item(field.Value))));

        /// <summary>A model's fields: known ones in order, then the ones the SDK did not know; absent optional fields are left out.</summary>
        public static Json Object(IReadOnlyList<KeyValuePair<string, Json>> extra, params (string Name, Json? Value)[] fields) =>
            Json.Object(extra.Concat(fields.Where(field => field.Value != null).Select(field => new KeyValuePair<string, Json>(field.Name, field.Value!))));
    }

    // @end
}
