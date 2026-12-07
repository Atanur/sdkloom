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
            public static void StringPositionsCountUtf16UnitsLikeJavaScript()
        {
            var text = "a\U0001F600bc";
            Check.Equal(5L, (long)text.Length);
            Check.Equal(4L, Js.IndexOf(text, "c"));
            Check.Equal(-1L, Js.IndexOf(text, "nope"));
            Check.Equal(0L, Js.IndexOf(text, ""));
            Check.Equal("bc", Js.Slice(text, 3));
            Check.Equal("a", Js.Slice(text, 0, 1));
            Check.Equal("ll", Js.Slice("hello", -3, -1));
            Check.Equal("", Js.Slice("hello", 2, 1));
            Check.Equal("hello", Js.Slice("hello", -100, 100));
        }

        public static void TrimStripsExactlyTheJavaScriptWhiteSpace()
        {
            Check.Equal("x y", Js.Trim("\u00a0\ufeff\u2028 x y \u3000\t\n"));
            // U+180E and U+200B are not white space in JavaScript.
            Check.Equal(5, Js.Trim("\u180e\u200bx\u200b\u180e").Length);
        }

        public static void SplitKeepsEveryPieceAndReplaceChangesTheFirstMatchOnly()
        {
            Check.Equal("[\"a\",\"\",\"b\",\"\"]", Js.Split("a,,b,", ",").ToJsonString());
            Check.Equal("[\"\"]", Js.Split("", ",").ToJsonString());
            Check.Throws<SdkException>(() => Js.Split("a", ""));
            Check.Equal("MixEd-Case e", Js.ReplaceFirst("Mixed-Case e", "e", "E"));
            Check.Equal("ba", Js.ReplaceAll("aaa", "aa", "b"));
        }

        public static void SortsStringsByUtf16UnitsAndNumbersByValue()
        {
            Check.Equal("[\"B\",\"a\",\"b\",\"\U0001F600\",\"\uff61\"]", Js.SortStrings(Json.Array("b", "\uff61", "\U0001F600", "a", "B")).ToJsonString());
            Check.Equal("[-2,1.5,9,10]", Js.SortNumbers(Json.Parse("[10,9,1.5,-2]"), false).ToJsonString());
            Check.Equal("[10,9,1.5,-2]", Js.SortNumbers(Json.Parse("[10,9,1.5,-2]"), true).ToJsonString());
            Check.Throws<SdkException>(() => Js.SortNumbers(Json.Array(1L, "2"), false));
            Check.Throws<SdkException>(() => Js.Join(Json.Array("a", 1L), ","));
            Check.Equal("a|b", Js.Join(Json.Array("a", "b"), "|"));
        }
    }
}
