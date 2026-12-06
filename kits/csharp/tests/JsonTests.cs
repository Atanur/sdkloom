using System.Collections.Generic;
using System.Linq;

namespace Sdkloom.Runtime.Tests
{
    public static class JsonTests
    {
        public static void ParsesAndWritesCompactlyKeepingNumberTextAndFieldOrder()
        {
            var value = Json.Parse(" {\"b\": 1.50, \"a\": [true, null, \"x\\u00e9\\n\"], \"big\": 12345678901234567890} ");

            Check.Equal("{\"b\":1.50,\"a\":[true,null,\"xé\\n\"],\"big\":12345678901234567890}", value.ToJsonString());
        }

        public static void RejectsInvalidJson()
        {
            foreach (var text in new[] { "", "01", "1.", "[1,]", "{\"a\" 1}", "\"open", "nul", "1 2" })
            {
                Check.Throws<SdkException>(() => Json.Parse(text));
            }
        }

        public static void AlaterDuplicateFieldWins()
        {
            Check.Equal("{\"a\":2}", Json.Parse("{\"a\":1,\"a\":2}").ToJsonString());
        }

        public static void WritesNumbersLikeJavaScript()
        {
            Check.Equal("0.1", NumberText.Of(0.1));
            Check.Equal("0.30000000000000004", NumberText.Of(0.1 + 0.2));
            Check.Equal("100", NumberText.Of(100.0));
            Check.Equal("1e+21", NumberText.Of(1e21));
            Check.Equal("123456789012345680000", NumberText.Of(123456789012345678901.0));
            Check.Equal("0.000001", NumberText.Of(1e-6));
            Check.Equal("1.5e-7", NumberText.Of(1.5e-7));
            Check.Equal("-2.5", NumberText.Of(-2.5));
            Check.Equal("null", Json.Float(double.NaN).ToJsonString());
        }

        public static void NonFiniteNumbersAreWrittenAsNullAndNumberTextIsChecked()
        {
            Json nan = double.NaN;

            Check.Equal("NaN", Js.Str(nan));
            Check.Equal("{\"x\":null}", Json.Object(("x", nan)).ToJsonString());
            Check.Equal("1e5", Json.Number("1e5").ToJsonString());
            Check.Throws<SdkException>(() => Json.Number("1,\"x\":2"));
        }

        public static void LargeObjectsBuildInLinearTime()
        {
            var watch = System.Diagnostics.Stopwatch.StartNew();
            var big = Json.Object(System.Linq.Enumerable.Range(0, 100000).Select(index => new KeyValuePair<string, Json>("k" + index, index)));

            Check.Equal(100000, big.Fields.Count);
            Check.True(watch.ElapsedMilliseconds < 5000, "100000 fields in " + watch.ElapsedMilliseconds + " ms");
            Check.Equal("{\"a\":3,\"b\":2}", Json.Parse("{\"a\":1,\"b\":2,\"a\":3}").ToJsonString().Replace("{\"b\":2,\"a\":3}", "{\"a\":3,\"b\":2}"));
        }

        public static void EqualityIgnoresFieldOrderAndComparesNumbersByValue()
        {
            Check.True(Json.Parse("{\"a\":1,\"b\":[1.50]}").Equals(Json.Parse("{\"b\":[1.5],\"a\":1.0}")), "same JSON");
            Check.Equal(Json.Parse("{\"a\":1,\"b\":2}").GetHashCode(), Json.Parse("{\"b\":2.0,\"a\":1}").GetHashCode());
            Check.True(!Json.Parse("[1,2]").Equals(Json.Parse("[2,1]")), "arrays keep their order");
            Check.True(!Json.Parse("1e-30").Equals(Json.Parse("0")), "a tiny number is not zero");
        }

        public static void DecimalsThatDoNotFitExactlyFail()
        {
            Check.Throws<DecodeException>(() => Decode.Decimal(Json.Parse("1e-30"), "$"));
            Check.Throws<DecodeException>(() => Decode.Decimal(Json.Str("1.23456789012345678901234567891"), "$"));
            Check.Equal(0.000m, Decode.Decimal(Json.Str("0.000"), "$"));
            Check.Equal(-12.30m, Decode.Decimal(Json.Parse("-1.230e1"), "$"));
        }

        public static void ReadsIntegersExactlyAndWholeFloats()
        {
            Check.Equal(9007199254740993L, Json.Parse("9007199254740993").AsLong());
            Check.Equal(2L, Json.Parse("2.0").AsLong());
            Check.Equal(null, Json.Parse("2.5").AsLong());
        }

        public static void DecodersCheckTypesAndNamePaths()
        {
            var error = Check.Throws<DecodeException>(() => Decode.List(Json.Parse("[1,\"x\"]"), "$.items", Decode.Integer));

            Check.Equal("$.items[1]", error.Path);
            Check.Equal("$.items[1]: expected an integer, got string \"x\"", error.Message);
            Check.Equal("DecodeError", error.Name);
        }

        public static void OneOfMismatchListsTheKindsAOneOfAccepts()
        {
            var error = Check.Throws<DecodeException>(() => throw Decode.OneOfMismatch("$.to", new[] { "string", "array" }, Json.Parse("5")));

            Check.Equal("$.to: expected a value of one of these JSON kinds: string, array, got number 5", error.Message);
        }

        public static void DecimalsKeepTheirScale()
        {
            Check.Equal("10.50", Decode.Decimal(Json.Str("10.50"), "$").ToString(System.Globalization.CultureInfo.InvariantCulture));
            Check.Equal("1000", Decode.Decimal(Json.Parse("1E+3"), "$").ToString(System.Globalization.CultureInfo.InvariantCulture));
            Check.Equal("\"0.015\"", Encode.Decimal(Decode.Decimal(Json.Parse("1.5e-2"), "$")).ToJsonString());
            Check.Throws<DecodeException>(() => Decode.Decimal(Json.Str("ten"), "$"));
        }

        public static void FieldsCanBeRequiredOptionalOrBoth()
        {
            var obj = Json.Parse("{\"a\":1,\"n\":null,\"x\":true}");

            Check.Equal(1L, Decode.Required(obj, "a", "$", Decode.Integer));
            Check.Equal("$.b: is required", Check.Throws<DecodeException>(() => Decode.Required(obj, "b", "$", Decode.Integer)).Message);
            Check.Equal(null, Decode.OptionalValue(obj, "b", "$", Decode.Integer));
            Check.Equal(false, Decode.Optional(obj, "b", "$", Decode.NullableValue<long>(Decode.Integer)).IsSet);
            // Many servers send null for a field they leave out: for an optional field that cannot be null it reads as absent.
            Check.Equal(null, Decode.OptionalValue(obj, "n", "$", Decode.Integer));
            Check.Equal(null, Decode.OptionalRef(obj, "n", "$", Decode.String));
            var present = Decode.Optional(obj, "n", "$", Decode.NullableValue<long>(Decode.Integer));
            Check.True(present.IsSet && present.Value == null, "a null field is set to null");
            Check.Equal("x", string.Join(",", ExtraNames(Decode.Extra(obj, "a", "n"))));
        }

        public static void EncodesModelsWithExtraFieldsAndWithoutAbsentOnes()
        {
            var extra = new[] { new KeyValuePair<string, Json>("later", Json.Int(1)) };

            Check.Equal("{\"later\":1,\"a\":\"x\",\"c\":null}", Encode.Object(extra, ("a", "x"), ("b", null), ("c", Json.Null)).ToJsonString());
        }

        private static IEnumerable<string> ExtraNames(IEnumerable<KeyValuePair<string, Json>> fields)
        {
            foreach (var field in fields)
            {
                yield return field.Key;
            }
        }
    }
}
