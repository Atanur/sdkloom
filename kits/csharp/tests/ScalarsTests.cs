using System.Linq;

namespace Sdkloom.Runtime.Tests
{
    public static class ScalarsTests
    {
        public static void DateTimesAreCheckedAndKeptAsReceived()
        {
            foreach (var text in new[] { "2026-01-01T00:00:00Z", "2026-01-01t00:00:00z", "2024-02-29T23:59:60.123456+23:59", "2026-12-31T12:00:00-05:30", "0000-01-01T00:00:00Z" })
            {
                Check.Equal(text, Decode.DateTimeString(Json.Str(text), "$"));
            }

            foreach (var text in new[] { "", "2026-01-01", "2026-01-01 00:00:00Z", "2026-13-01T00:00:00Z", "2026-02-29T00:00:00Z", "1900-02-29T00:00:00Z", "2026-04-31T00:00:00Z", "2026-01-01T24:00:00Z", "2026-01-01T00:60:00Z", "2026-01-01T00:00:61Z", "2026-01-01T00:00:00", "2026-01-01T00:00:00.Z", "2026-01-01T00:00:00+24:00", "2026-01-01T00:00:00+01:60", "2026-01-01T00:00:00+0100", "2026-01-01T00:00:00Zx", "x" })
            {
                var error = Check.Throws<DecodeException>(() => Decode.DateTimeString(Json.Str(text), "$.at"));
                Check.True(error.Message.StartsWith("$.at: expected an RFC 3339 date-time, got string", System.StringComparison.Ordinal), error.Message);
            }

            Check.Throws<DecodeException>(() => Decode.DateTimeString(Json.Int(1), "$"));
        }

        public static void DatesAreChecked()
        {
            Check.Equal("2000-02-29", Decode.DateString(Json.Str("2000-02-29"), "$"));
            foreach (var text in new[] { "2026-02-29", "2026-00-10", "2026-01-00", "2026-01-32", "2026-1-01", "2026-01-01T00:00:00Z", "20260101", "" })
            {
                Check.Throws<DecodeException>(() => Decode.DateString(Json.Str(text), "$"));
            }
        }

        public static void UuidsAreCheckedAndKeptAsReceived()
        {
            Check.Equal("00000000-0000-4000-8000-000000000000", Decode.UuidString(Json.Str("00000000-0000-4000-8000-000000000000"), "$"));
            Check.Equal("ABCDEF01-2345-6789-abcd-ef0123456789", Decode.UuidString(Json.Str("ABCDEF01-2345-6789-abcd-ef0123456789"), "$"));
            foreach (var text in new[] { "", "00000000-0000-4000-8000-00000000000", "00000000000040008000000000000000", "0000000g-0000-4000-8000-000000000000", "{00000000-0000-4000-8000-000000000000}" })
            {
                Check.Throws<DecodeException>(() => Decode.UuidString(Json.Str(text), "$"));
            }
        }

        public static void BytesAreStandardBase64WithOptionalPadding()
        {
            Check.Equal("AQID", Encode.Bytes(new byte[] { 1, 2, 3 }).AsString());
            Check.Equal("AQI=", Encode.Bytes(new byte[] { 1, 2 }).AsString());
            Check.Equal(string.Empty, Encode.Bytes(new byte[0]).AsString());
            Check.True(Decode.Bytes(Json.Str("AQI="), "$").SequenceEqual(new byte[] { 1, 2 }), "padded");
            Check.True(Decode.Bytes(Json.Str("AQI"), "$").SequenceEqual(new byte[] { 1, 2 }), "unpadded");
            Check.True(Decode.Bytes(Json.Str("AQ"), "$").SequenceEqual(new byte[] { 1 }), "unpadded 1");
            Check.True(Decode.Bytes(Json.Str("+/8="), "$").SequenceEqual(new byte[] { 0xfb, 0xff }), "alphabet");
            Check.Equal(0, Decode.Bytes(Json.Str(string.Empty), "$").Length);
        }

        public static void BadBase64IsADecodeError()
        {
            foreach (var text in new[] { "-_8=", "A", "AQIDB", "AQ=", "AQ===", "AQID=", "A Q I D", "AQ\n", "=AQI", "AQI=A" })
            {
                var error = Check.Throws<DecodeException>(() => Decode.Bytes(Json.Str(text), "$.blob"));
                Check.True(error.Message.StartsWith("$.blob: expected base64 bytes, got string", System.StringComparison.Ordinal), error.Message);
            }

            Check.Throws<DecodeException>(() => Decode.Bytes(Json.Int(1), "$"));
        }

        public static void UnknownKeepsAnyValueAndNullIsRejectedOnlyWhereAskedFor()
        {
            var raw = Json.Parse("{\"b\":[1,null,{\"x\":1.50}],\"a\":null}");

            Check.Equal(raw.ToJsonString(), Decode.Unknown(raw, "$").ToJsonString());
            Check.True(Decode.Unknown(Json.Null, "$").IsNull, "null is a value");
            Check.Throws<DecodeException>(() => Decode.UnknownNotNull(Json.Null, "$"));
            Check.Equal("[]", Decode.UnknownNotNull(Json.Array(), "$").ToJsonString());
        }
    }
}
