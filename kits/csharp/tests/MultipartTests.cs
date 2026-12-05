// @requirement SDKL-HTTP-005
using System.Text;

namespace Sdkloom.Runtime.Tests
{
    public static class MultipartTests
    {
        public static void EncodesFieldsAndFilesInOrderWithDispositionsAndTheClosingBoundary()
        {
            var form = new MultipartForm().Field("title", "Q4 \u00fc").File("report", "q4 \"final\".csv", "text/csv", Encoding.UTF8.GetBytes("a,b\r\n1,2"));
            Check.Equal(
                "--b0undary\r\nContent-Disposition: form-data; name=\"title\"\r\n\r\nQ4 \u00fc\r\n"
                    + "--b0undary\r\nContent-Disposition: form-data; name=\"report\"; filename=\"q4 %22final%22.csv\"\r\nContent-Type: text/csv\r\n\r\na,b\r\n1,2\r\n"
                    + "--b0undary--\r\n",
                Encoding.UTF8.GetString(form.Encode("b0undary")));
        }

        public static void AFormIsImmutableAndItsRandomBoundaryIsReadBackFromTheBody()
        {
            var empty = new MultipartForm();
            var one = empty.Field("a", "1");
            var boundary = MultipartForm.BoundaryOf(one.ToBody());

            Check.Equal(0, empty.Parts.Count);
            Check.Equal(1, one.Parts.Count);
            Check.True(boundary.StartsWith("sdkloom-", System.StringComparison.Ordinal) && boundary.Length == 44, boundary);
            Check.True(boundary != MultipartForm.BoundaryOf(one.ToBody()), "random");
            Check.Equal("b", MultipartForm.BoundaryOf(empty.Encode("b")));
        }
    }
}
