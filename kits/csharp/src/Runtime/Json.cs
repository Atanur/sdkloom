// sdkloom C# kit: JSON values, parsing and writing. netstandard2.1 has no JSON library (System.Text.Json is a NuGet
// package there), so the kit has its own.

using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Text;

namespace Sdkloom.Runtime
{
    // @block       json.value
    // @summary     An immutable JSON value that keeps numbers exactly as written and object fields in order, with a strict parser and a compact writer that prints numbers like JavaScript.
    // @versions    >=3
    // @source      [1] https://www.rfc-editor.org/rfc/rfc8259#section-4
    // @quote       [1] "An object structure is represented as a pair of curly brackets surrounding zero or more name/value pairs (or members)."
    // @source      [2] https://learn.microsoft.com/en-us/dotnet/standard/base-types/standard-numeric-format-strings
    // @quote       [2] "A string that can round-trip to an identical number."
    // @retrieved   2026-12-05
    // @tests       tests/JsonTests.cs
    // @requirement SDKL-JSON-001
    // @requirement SDKL-JSON-004

    /// <summary>What a JSON value is.</summary>
    public enum JsonKind
    {
        Null,
        Bool,
        Number,
        String,
        Array,
        Object,
    }

    /// <summary>A JSON value. Numbers keep their text so 64-bit integers and decimals stay exact; objects keep field order.</summary>
    public sealed class Json : IEquatable<Json>
    {
        public static readonly Json Null = new Json(JsonKind.Null, null, null, null);
        public static readonly Json True = new Json(JsonKind.Bool, "true", null, null);
        public static readonly Json False = new Json(JsonKind.Bool, "false", null, null);

        private readonly string? _text;
        private readonly IReadOnlyList<Json>? _items;
        private readonly IReadOnlyList<KeyValuePair<string, Json>>? _fields;

        private Json(JsonKind kind, string? text, IReadOnlyList<Json>? items, IReadOnlyList<KeyValuePair<string, Json>>? fields)
        {
            Kind = kind;
            _text = text;
            _items = items;
            _fields = fields;
        }

        public JsonKind Kind { get; }

        public bool IsNull => Kind == JsonKind.Null;

        /// <summary>The items of an array; empty for anything else.</summary>
        public IReadOnlyList<Json> Items => _items ?? System.Array.Empty<Json>();

        /// <summary>The fields of an object, in order; empty for anything else.</summary>
        public IReadOnlyList<KeyValuePair<string, Json>> Fields => _fields ?? System.Array.Empty<KeyValuePair<string, Json>>();

        public static Json Bool(bool value) => value ? True : False;

        public static Json Int(long value) => new Json(JsonKind.Number, value.ToString(CultureInfo.InvariantCulture), null, null);

        /// <summary>A number written like JavaScript's String(number); NaN and infinities become null.</summary>
        public static Json Float(double value) => double.IsNaN(value) || double.IsInfinity(value) ? Null : new Json(JsonKind.Number, NumberText.Of(value), null, null);

        /// <summary>A number from its JSON text, kept as written; anything that is not a JSON number fails.</summary>
        public static Json Number(string text) => IsNumberText(text) ? new Json(JsonKind.Number, text, null, null) : throw new SdkException("invalid JSON number " + text);

        /// <summary>A number whose text the parser has already checked.</summary>
        internal static Json NumberOf(string text) => new Json(JsonKind.Number, text, null, null);

        private static bool IsNumberText(string text)
        {
            try
            {
                return new JsonParser(text).Document().Kind == JsonKind.Number;
            }
            catch (SdkException)
            {
                return false;
            }
        }

        /// <summary>Text of a number that JSON cannot write (NaN, Infinity): String() prints it, JSON writes null.</summary>
        private static bool IsNonFinite(string? text) => text == "NaN" || text == "Infinity" || text == "-Infinity";

        public static Json Str(string value) => new Json(JsonKind.String, value, null, null);

        public static Json Array(IEnumerable<Json> items) => new Json(JsonKind.Array, null, items.ToArray(), null);

        public static Json Array(params Json[] items) => new Json(JsonKind.Array, null, (Json[])items.Clone(), null);

        /// <summary>An object from fields in order; a later field replaces an earlier one with the same name.</summary>
        public static Json Object(IEnumerable<KeyValuePair<string, Json>> fields)
        {
            // Linear: the position of each name is kept in a dictionary; a replaced field leaves a hole, dropped at the end.
            var list = new List<KeyValuePair<string, Json>?>();
            var positions = new Dictionary<string, int>();
            foreach (var field in fields)
            {
                if (positions.TryGetValue(field.Key, out var index))
                {
                    list[index] = null;
                }

                positions[field.Key] = list.Count;
                list.Add(field);
            }

            return new Json(JsonKind.Object, null, null, list.Where(field => field.HasValue).Select(field => field!.Value).ToArray());
        }

        public static Json Object(params (string Name, Json Value)[] fields) => Object(fields.Select(field => new KeyValuePair<string, Json>(field.Name, field.Value)));

        public static implicit operator Json(long value) => Int(value);

        /// <summary>A non-finite number keeps its text ("NaN", "Infinity") so String() still prints it.</summary>
        public static implicit operator Json(double value) => new Json(JsonKind.Number, NumberText.Of(value), null, null);

        public static implicit operator Json(bool value) => Bool(value);

        public static implicit operator Json(string? value) => value == null ? Null : Str(value);

        /// <summary>The value of an object field; null for a missing field or a non-object.</summary>
        public Json? Get(string name)
        {
            if (_fields == null)
            {
                return null;
            }

            for (var i = _fields.Count - 1; i >= 0; i--)
            {
                if (_fields[i].Key == name)
                {
                    return _fields[i].Value;
                }
            }

            return null;
        }

        /// <summary>A copy of this object with the field set, replacing an existing one; anything else is returned as is.</summary>
        public Json With(string name, Json value)
        {
            if (Kind != JsonKind.Object)
            {
                return this;
            }

            var list = Fields.ToList();
            var index = list.FindIndex(field => field.Key == name);
            if (index >= 0)
            {
                list[index] = new KeyValuePair<string, Json>(name, value);
            }
            else
            {
                list.Add(new KeyValuePair<string, Json>(name, value));
            }

            return new Json(JsonKind.Object, null, null, list);
        }

        public string? AsString() => Kind == JsonKind.String ? _text : null;

        public bool? AsBool() => Kind == JsonKind.Bool ? _text == "true" : (bool?)null;

        public double? AsDouble() => Kind == JsonKind.Number && double.TryParse(_text, NumberStyles.Float, CultureInfo.InvariantCulture, out var value) ? value : (double?)null;

        /// <summary>The value as a 64-bit integer: exact digits, or a number without a fraction (2.0).</summary>
        public long? AsLong()
        {
            if (Kind != JsonKind.Number)
            {
                return null;
            }

            if (long.TryParse(_text, NumberStyles.AllowLeadingSign, CultureInfo.InvariantCulture, out var exact))
            {
                return exact;
            }

            var value = AsDouble();
            return value.HasValue && Math.Floor(value.Value) == value.Value && Math.Abs(value.Value) < 9.223372036854776e18 ? (long)value.Value : (long?)null;
        }

        /// <summary>The number's text as it was read or written; null for anything else.</summary>
        public string? NumberString => Kind == JsonKind.Number ? _text : null;

        /// <summary>Compact JSON text: no spaces, characters outside ASCII as they are, numbers as they were read.</summary>
        public string ToJsonString()
        {
            var output = new StringBuilder();
            Write(output, this);
            return output.ToString();
        }

        public override string ToString() => ToJsonString();

        /// <summary>Parses JSON text; the whole input must be one value. Fails with an SdkException.</summary>
        public static Json Parse(string text) => new JsonParser(text).Document();

        /// <summary>JSON equality: objects are equal whatever the order of their fields, numbers by value (1.0 equals 1).</summary>
        public bool Equals(Json? other)
        {
            if (other is null || other.Kind != Kind)
            {
                return false;
            }

            switch (Kind)
            {
                case JsonKind.Array:
                    return Items.SequenceEqual(other.Items);
                case JsonKind.Object:
                    return Fields.Count == other.Fields.Count && Fields.All(field => other.Get(field.Key) is Json value && field.Value.Equals(value));
                case JsonKind.Number:
                    return _text == other._text || NumberKey() == other.NumberKey();
                default:
                    return _text == other._text;
            }
        }

        public override bool Equals(object? obj) => obj is Json other && Equals(other);

        public override int GetHashCode()
        {
            switch (Kind)
            {
                case JsonKind.Array:
                    return Items.Aggregate(17, (hash, item) => (hash * 31) + item.GetHashCode());
                case JsonKind.Object:
                    // Order-independent, like Equals.
                    return Fields.Aggregate(19, (hash, field) => hash ^ (field.Key.GetHashCode() * 31) ^ field.Value.GetHashCode());
                case JsonKind.Number:
                    return NumberKey().GetHashCode();
                default:
                    return (_text ?? "").GetHashCode();
            }
        }

        /// <summary>A number compared by value: exactly as a decimal when it fits one, else as a double.</summary>
        private string NumberKey()
        {
            var fits = decimal.TryParse(_text, NumberStyles.Float, CultureInfo.InvariantCulture, out var exact);
            // A number too small for decimal parses as 0; it is compared as a double instead.
            if (fits && (exact != 0m || AsDouble() == 0))
            {
                // Dividing by 1.000…0 drops trailing zeros, so 1.50 and 1.5 give the same text.
                return (exact / 1.000000000000000000000000000000000m).ToString(CultureInfo.InvariantCulture);
            }

            return (AsDouble() ?? double.NaN).ToString("R", CultureInfo.InvariantCulture);
        }

        private static void WriteString(StringBuilder output, string text)
        {
            output.Append('"');
            foreach (var c in text)
            {
                switch (c)
                {
                    case '"': output.Append("\\\""); break;
                    case '\\': output.Append("\\\\"); break;
                    case '\n': output.Append("\\n"); break;
                    case '\r': output.Append("\\r"); break;
                    case '\t': output.Append("\\t"); break;
                    case '\b': output.Append("\\b"); break;
                    case '\f': output.Append("\\f"); break;
                    default:
                        if (c < 0x20)
                        {
                            output.Append("\\u").Append(((int)c).ToString("x4", CultureInfo.InvariantCulture));
                        }
                        else
                        {
                            output.Append(c);
                        }

                        break;
                }
            }

            output.Append('"');
        }

        private static void Write(StringBuilder output, Json value)
        {
            switch (value.Kind)
            {
                case JsonKind.Null:
                    output.Append("null");
                    break;
                case JsonKind.Bool:
                    output.Append(value._text);
                    break;
                case JsonKind.Number:
                    // JSON.stringify writes NaN and the infinities as null.
                    output.Append(IsNonFinite(value._text) ? "null" : value._text);
                    break;
                case JsonKind.String:
                    WriteString(output, value._text ?? "");
                    break;
                case JsonKind.Array:
                    output.Append('[');
                    for (var i = 0; i < value.Items.Count; i++)
                    {
                        if (i > 0)
                        {
                            output.Append(',');
                        }

                        Write(output, value.Items[i]);
                    }

                    output.Append(']');
                    break;
                default:
                    output.Append('{');
                    for (var i = 0; i < value.Fields.Count; i++)
                    {
                        if (i > 0)
                        {
                            output.Append(',');
                        }

                        WriteString(output, value.Fields[i].Key);
                        output.Append(':');
                        Write(output, value.Fields[i].Value);
                    }

                    output.Append('}');
                    break;
            }
        }
    }

    /// <summary>String(number) as JavaScript writes it: shortest digits, plain between 1e-7 and 1e21, exponent form otherwise.</summary>
    public static class NumberText
    {
        public static string Of(double value)
        {
            if (double.IsNaN(value))
            {
                return "NaN";
            }

            if (double.IsInfinity(value))
            {
                return value > 0 ? "Infinity" : "-Infinity";
            }

            if (value == 0)
            {
                return "0";
            }

            var sign = value < 0 ? "-" : "";
            var magnitude = Math.Abs(value);
            // Since .NET Core 3.0, "R" gives the shortest digits that read back as the same value, e.g. "1.2345E-07".
            var scientific = ToScientific(magnitude.ToString("R", CultureInfo.InvariantCulture));
            var parts = scientific.Split('E');
            var digits = parts[0].Replace(".", "").TrimEnd('0');
            if (digits.Length == 0)
            {
                digits = "0";
            }

            var exponent = int.Parse(parts[1], NumberStyles.AllowLeadingSign, CultureInfo.InvariantCulture);
            if (magnitude >= 1e21 || magnitude < 1e-6)
            {
                var mantissa = digits.Length > 1 ? digits.Substring(0, 1) + "." + digits.Substring(1) : digits;
                return sign + mantissa + "e" + (exponent >= 0 ? "+" : "-") + Math.Abs(exponent).ToString(CultureInfo.InvariantCulture);
            }

            var point = exponent + 1;
            if (point <= 0)
            {
                return sign + "0." + new string('0', -point) + digits;
            }

            if (point >= digits.Length)
            {
                return sign + digits + new string('0', point - digits.Length);
            }

            return sign + digits.Substring(0, point) + "." + digits.Substring(point);
        }

        /// <summary>"1234.5" or "1.2345E-07" as d.dddE±x.</summary>
        private static string ToScientific(string text)
        {
            var at = text.IndexOfAny(new[] { 'E', 'e' });
            var mantissa = at < 0 ? text : text.Substring(0, at);
            var exponent = at < 0 ? 0 : int.Parse(text.Substring(at + 1), NumberStyles.AllowLeadingSign, CultureInfo.InvariantCulture);
            var dot = mantissa.IndexOf('.');
            var whole = dot < 0 ? mantissa : mantissa.Substring(0, dot);
            var fraction = dot < 0 ? "" : mantissa.Substring(dot + 1);
            var digits = (whole + fraction).TrimStart('0');
            var leading = (whole + fraction).Length - digits.Length;
            exponent += whole.Length - 1 - leading;
            return (digits.Length == 0 ? "0" : digits.Substring(0, 1) + "." + digits.Substring(1)) + "E" + exponent.ToString(CultureInfo.InvariantCulture);
        }
    }

    internal sealed class JsonParser
    {
        private const int MaxDepth = 512;
        private readonly string _text;
        private int _at;

        public JsonParser(string text)
        {
            _text = text;
        }

        public Json Document()
        {
            Space();
            var value = Value(0);
            Space();
            if (_at != _text.Length)
            {
                throw Fail("unexpected text");
            }

            return value;
        }

        private SdkException Fail(string what) => new SdkException("invalid JSON: " + what + " at " + _at.ToString(CultureInfo.InvariantCulture));

        private char? Peek => _at < _text.Length ? _text[_at] : (char?)null;

        private void Space()
        {
            while (_at < _text.Length && (_text[_at] == ' ' || _text[_at] == '\t' || _text[_at] == '\n' || _text[_at] == '\r'))
            {
                _at++;
            }
        }

        private Json Literal(string word, Json value)
        {
            if (string.CompareOrdinal(_text, _at, word, 0, word.Length) != 0)
            {
                throw Fail("unexpected character");
            }

            _at += word.Length;
            return value;
        }

        private Json Value(int depth)
        {
            if (depth > MaxDepth)
            {
                throw Fail("too deeply nested");
            }

            switch (Peek)
            {
                case null: throw Fail("unexpected end");
                case 'n': return Literal("null", Json.Null);
                case 't': return Literal("true", Json.True);
                case 'f': return Literal("false", Json.False);
                case '"': return Json.Str(ReadString());
                case '[': return ReadArray(depth);
                case '{': return ReadObject(depth);
                default: return ReadNumber();
            }
        }

        private Json ReadArray(int depth)
        {
            _at++;
            var items = new List<Json>();
            Space();
            if (Peek == ']')
            {
                _at++;
                return Json.Array(items);
            }

            while (true)
            {
                Space();
                items.Add(Value(depth + 1));
                Space();
                switch (Peek)
                {
                    case ',': _at++; break;
                    case ']': _at++; return Json.Array(items);
                    default: throw Fail("expected , or ]");
                }
            }
        }

        private Json ReadObject(int depth)
        {
            _at++;
            var fields = new List<KeyValuePair<string, Json>>();
            Space();
            if (Peek == '}')
            {
                _at++;
                return Json.Object(fields);
            }

            while (true)
            {
                Space();
                if (Peek != '"')
                {
                    throw Fail("expected a field name");
                }

                var key = ReadString();
                Space();
                if (Peek != ':')
                {
                    throw Fail("expected :");
                }

                _at++;
                Space();
                fields.Add(new KeyValuePair<string, Json>(key, Value(depth + 1)));
                Space();
                switch (Peek)
                {
                    case ',': _at++; break;
                    case '}': _at++; return Json.Object(fields);
                    default: throw Fail("expected , or }");
                }
            }
        }

        private int Digits()
        {
            var begin = _at;
            while (_at < _text.Length && _text[_at] >= '0' && _text[_at] <= '9')
            {
                _at++;
            }

            return _at - begin;
        }

        private Json ReadNumber()
        {
            var start = _at;
            if (Peek == '-')
            {
                _at++;
            }

            var wholeStart = _at;
            var whole = Digits();
            if (whole == 0 || (whole > 1 && _text[wholeStart] == '0'))
            {
                throw Fail("invalid number");
            }

            if (Peek == '.')
            {
                _at++;
                if (Digits() == 0)
                {
                    throw Fail("invalid number");
                }
            }

            if (Peek == 'e' || Peek == 'E')
            {
                _at++;
                if (Peek == '+' || Peek == '-')
                {
                    _at++;
                }

                if (Digits() == 0)
                {
                    throw Fail("invalid number");
                }
            }

            return Json.NumberOf(_text.Substring(start, _at - start));
        }

        private int Hex()
        {
            if (_at + 4 > _text.Length || !int.TryParse(_text.Substring(_at, 4), NumberStyles.AllowHexSpecifier, CultureInfo.InvariantCulture, out var value))
            {
                throw Fail("bad \\u escape");
            }

            _at += 4;
            return value;
        }

        private string ReadString()
        {
            _at++;
            var output = new StringBuilder();
            while (true)
            {
                var c = Peek;
                if (c == null || c < 0x20)
                {
                    throw Fail("unterminated string");
                }

                _at++;
                if (c == '"')
                {
                    return output.ToString();
                }

                if (c != '\\')
                {
                    output.Append(c.Value);
                    continue;
                }

                var escape = Peek ?? throw Fail("unexpected end");
                _at++;
                switch (escape)
                {
                    case '"': output.Append('"'); break;
                    case '\\': output.Append('\\'); break;
                    case '/': output.Append('/'); break;
                    case 'b': output.Append('\b'); break;
                    case 'f': output.Append('\f'); break;
                    case 'n': output.Append('\n'); break;
                    case 'r': output.Append('\r'); break;
                    case 't': output.Append('\t'); break;
                    case 'u': output.Append((char)Hex()); break;
                    default: throw Fail("bad escape");
                }
            }
        }
    }

    // @end
}
