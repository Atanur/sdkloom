// @requirement SDKL-HTTP-007
using System.Text;

namespace Sdkloom.Runtime.Tests
{
    public static class FormTests
    {
        private static string Text(Json value) => Encoding.UTF8.GetString(FormBody.Encode(value));

        public static void SortsFieldsRepeatsListsAndLeavesOutNullFields()
        {
            var body = Json.Object(("scope", Json.Array("read", "write")), ("grant_type", "client_credentials"), ("gone", Json.Null), ("client_id", "app 1"));

            Check.Equal("application/x-www-form-urlencoded", FormBody.Type);
            Check.Equal("client_id=app+1&grant_type=client_credentials&scope=read&scope=write", Text(body));
        }

        public static void PercentEncodesLikeAQueryAndWritesNumbersAndBoolsAsText()
        {
            var body = Json.Object(("a", "a&b=c~d ü"), ("n", Json.Int(3600)), ("big", Json.Number("9223372036854775807")), ("on", Json.True), ("off", Json.False), ("ratio", Json.Float(0.5)));

            Check.Equal("a=a%26b%3Dc%7Ed+%C3%BC&big=9223372036854775807&n=3600&off=false&on=true&ratio=0.5", Text(body));
        }

        public static void RefusesWhatIsNotAnObjectAndNestedValues()
        {
            Check.Throws<SdkArgumentException>(() => FormBody.Encode(Json.Str("x")));
            Check.Throws<SdkArgumentException>(() => FormBody.Encode(Json.Array()));
            Check.Throws<SdkArgumentException>(() => FormBody.Encode(Json.Object(("nested", Json.Object(("a", Json.Int(1)))))));
            Check.Throws<SdkArgumentException>(() => FormBody.Encode(Json.Object(("nested", Json.Array(Json.Array())))));
        }
    }
}
