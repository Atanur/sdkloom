// @requirement SDKL-XPILE-001
// @requirement SDKL-HELP-001
using System.Linq;

namespace Sdkloom.Runtime.Tests
{
    public static class LangTests
    {
        public static void StringOfValuesIsJavaScripts()
        {
            Check.Equal("null", Js.Str(Json.Null));
            Check.Equal("2", Js.Str(Json.Parse("2.0")));
            Check.Equal("1,,x", Js.Str(Json.Array(1L, Json.Null, "x")));
            Check.Equal("[object Object]", Js.Str(Json.Parse("{}")));
            Check.Equal("1e-7", Js.Str(1e-7));
        }

        public static void NumberOfTextIsJavaScripts()
        {
            Check.Equal(0.0, Js.Number(" \u00a0"));
            Check.Equal(255.0, Js.Number("0xff"));
            Check.Equal(-1500.0, Js.Number(" -1.5e3\n"));
            Check.True(double.IsNaN(Js.Number("1e")) && double.IsNaN(Js.Number("abc")) && double.IsNaN(Js.Number("--1")), "NaN");
            Check.Equal(double.PositiveInfinity, Js.Number("Infinity"));
        }

        public static void ArithmeticAndComparison()
        {
            Check.Equal(-1L, Js.Rem(-7, 3));
            Check.Throws<SdkException>(() => Js.Rem(1, 0));
            Check.Equal(0L, Js.Rem(long.MinValue, -1));
            Check.True(double.IsNaN(Js.Pow(1, double.PositiveInfinity)), "1 ** Infinity is NaN");
            Check.True(Js.Same(Json.Parse("2"), Json.Parse("2.0")), "2 === 2.0");
            Check.True(!Js.Same(Json.True, Json.Int(1)), "true !== 1");
        }

        public static void BtoaAndFieldReads()
        {
            Check.Equal("dXNlcjpwYXNz", Js.Btoa("user:pass"));
            Check.Throws<SdkException>(() => Js.Btoa("ğ"));
            Check.True(Js.Get(Json.Parse("{}"), "a").IsNull, "missing is null");
            Check.Equal("Cannot read properties of null (reading 'a')", Check.Throws<SdkException>(() => Js.Get(Json.Null, "a")).Message);
            Check.Equal("TypeError: expected an integer, got \"x\"", Check.Throws<SdkException>(() => Js.ToLong("x")).Message);
            var random = Js.Random();
            Check.True(random >= 0 && random < 1, "random in [0, 1)");
        }

        public static void MiddlewareHelpersMakeUuidsAndHmacs()
        {
            var ids = Enumerable.Range(0, 100).Select(_ => Js.RandomUuid()).ToList();
            Check.Equal(100, ids.Distinct().Count());
            Check.True(ids.All(id => System.Text.RegularExpressions.Regex.IsMatch(id, "^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$")), string.Join(",", ids.Take(3)));
            Check.Equal("5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843", Js.HmacSha256Hex("Jefe", "what do ya want for nothing?"));
            Check.Equal("W9zBRr9gdU5qBCQmCJV1x1oAPwidJzmDnexYuWTsOEM=", Js.HmacSha256Base64("Jefe", "what do ya want for nothing?"));
        }
    }
}