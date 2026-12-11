// sdkloom C# kit: decoders and encoders for the scalars JSON has no type for (dates, UUIDs, bytes) and for any JSON value.

using System;

namespace Sdkloom.Runtime
{
    // @block       models.scalars
    // @summary     Decoders for the scalars JSON has no type for: RFC 3339 date-time and full-date and UUIDs in 8-4-4-4-12 hex form (checked when read, kept as the string received, never checked when sent), bytes as RFC 4648 base64 (padding optional on read, always written) and any JSON value kept as received.
    // @versions    >=3
    // @source      [1] https://www.rfc-editor.org/rfc/rfc3339#section-5.6
    // @quote       [1] "full-date       = date-fullyear "-" date-month "-" date-mday"
    // @source      [2] https://www.rfc-editor.org/rfc/rfc4648#section-4
    // @quote       [2] "The Base 64 encoding is designed to represent arbitrary sequences of octets in a form that allows the use of both upper- and lowercase letters but that need not be human readable."
    // @source      [3] https://learn.microsoft.com/en-us/dotnet/api/system.convert.frombase64string
    // @quote       [3] "Converts the specified string, which encodes binary data as base-64 digits, to an equivalent 8-bit unsigned integer array."
    // @retrieved   2026-12-11
    // @tests       tests/ScalarsTests.cs
    // @requirement SDKL-JSON-001
    // @requirement SDKL-JSON-002

    public static partial class Decode
    {
        private static bool IsDigit(char c) => c >= '0' && c <= '9';

        private static bool Digits(string text, int start, int count)
        {
            if (start + count > text.Length)
            {
                return false;
            }

            for (var i = start; i < start + count; i++)
            {
                if (!IsDigit(text[i]))
                {
                    return false;
                }
            }

            return true;
        }

        private static int Number2(string text, int start) => ((text[start] - '0') * 10) + (text[start + 1] - '0');

        private static int DaysInMonth(int year, int month)
        {
            if (month == 2)
            {
                return (year % 4 == 0 && year % 100 != 0) || year % 400 == 0 ? 29 : 28;
            }

            return month == 4 || month == 6 || month == 9 || month == 11 ? 30 : 31;
        }

        /// <summary>YYYY-MM-DD at the start of the text, with a real month and day.</summary>
        private static bool IsFullDate(string text)
        {
            if (!Digits(text, 0, 4) || text.Length < 10 || text[4] != '-' || !Digits(text, 5, 2) || text[7] != '-' || !Digits(text, 8, 2))
            {
                return false;
            }

            var year = (Number2(text, 0) * 100) + Number2(text, 2);
            var month = Number2(text, 5);
            var day = Number2(text, 8);
            return month >= 1 && month <= 12 && day >= 1 && day <= DaysInMonth(year, month);
        }

        /// <summary>hh:mm:ss, an optional fraction and Z or a numeric offset, from index 11 to the end.</summary>
        private static bool IsFullTime(string text)
        {
            if (!Digits(text, 11, 2) || text.Length < 19 || text[13] != ':' || !Digits(text, 14, 2) || text[16] != ':' || !Digits(text, 17, 2))
            {
                return false;
            }

            if (Number2(text, 11) > 23 || Number2(text, 14) > 59 || Number2(text, 17) > 60)
            {
                return false;
            }

            var at = 19;
            if (at < text.Length && text[at] == '.')
            {
                at++;
                var start = at;
                while (at < text.Length && IsDigit(text[at]))
                {
                    at++;
                }

                if (at == start)
                {
                    return false;
                }
            }

            if (at < text.Length && (text[at] == 'Z' || text[at] == 'z'))
            {
                return at + 1 == text.Length;
            }

            return at < text.Length
                && (text[at] == '+' || text[at] == '-')
                && text.Length == at + 6
                && Digits(text, at + 1, 2)
                && text[at + 3] == ':'
                && Digits(text, at + 4, 2)
                && Number2(text, at + 1) <= 23
                && Number2(text, at + 4) <= 59;
        }

        /// <summary>An RFC 3339 date-time, kept as the string received.</summary>
        public static string DateTimeString(Json value, string path)
        {
            var text = value.AsString();
            if (text == null || text.Length < 11 || !IsFullDate(text) || (text[10] != 'T' && text[10] != 't') || !IsFullTime(text))
            {
                throw Mismatch(path, "an RFC 3339 date-time", value);
            }

            return text;
        }

        /// <summary>An RFC 3339 full-date (YYYY-MM-DD), kept as the string received.</summary>
        public static string DateString(Json value, string path)
        {
            var text = value.AsString();
            if (text == null || text.Length != 10 || !IsFullDate(text))
            {
                throw Mismatch(path, "an RFC 3339 full-date", value);
            }

            return text;
        }

        private static bool IsHex(char c) => IsDigit(c) || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F');

        /// <summary>A UUID in 8-4-4-4-12 hex form, either case, kept as the string received.</summary>
        public static string UuidString(Json value, string path)
        {
            var text = value.AsString();
            var valid = text != null && text.Length == 36;
            for (var i = 0; valid && i < 36; i++)
            {
                valid = i == 8 || i == 13 || i == 18 || i == 23 ? text![i] == '-' : IsHex(text![i]);
            }

            return valid ? text! : throw Mismatch(path, "a UUID", value);
        }

        private static bool IsBase64Digit(char c) => (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || IsDigit(c) || c == '+' || c == '/';

        /// <summary>Standard base64 (RFC 4648 section 4); the padding may be left out, nothing else is accepted.</summary>
        public static byte[] Bytes(Json value, string path)
        {
            var text = value.AsString();
            if (text == null)
            {
                throw Mismatch(path, "base64 bytes", value);
            }

            var end = text.Length;
            while (end > 0 && text[end - 1] == '=')
            {
                end--;
            }

            var padding = text.Length - end;
            for (var i = 0; i < end; i++)
            {
                if (!IsBase64Digit(text[i]))
                {
                    throw Mismatch(path, "base64 bytes", value);
                }
            }

            var rest = end % 4;
            if (rest == 1 || padding > 2 || (padding > 0 && padding != 4 - rest) || (padding > 0 && rest == 0))
            {
                throw Mismatch(path, "base64 bytes", value);
            }

            var padded = padding > 0 || rest == 0 ? text : text + new string('=', 4 - rest);
            try
            {
                return Convert.FromBase64String(padded);
            }
            catch (FormatException)
            {
                throw Mismatch(path, "base64 bytes", value);
            }
        }

        /// <summary>Any JSON value, null included, kept as received.</summary>
        public static Json Unknown(Json value, string path) => value;

        /// <summary>Any JSON value except null: what a model field of type unknown that is not nullable reads.</summary>
        public static Json UnknownNotNull(Json value, string path) => value.IsNull ? throw Mismatch(path, "a value that is not null", value) : value;
    }

    public static partial class Encode
    {
        /// <summary>Bytes as standard base64 with padding.</summary>
        public static Json Bytes(byte[] value) => Json.Str(Convert.ToBase64String(value));
    }

    // @end
}
