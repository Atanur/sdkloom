// @requirement SDKL-HTTP-005
// @requirement SDKL-HTTP-013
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

        private static readonly PartSpec[] Parts = { new PartSpec("caption", false, true), new PartSpec("file", true, false, "text/csv") };

        private static string Problem(MultipartForm form) => Check.Throws<SdkArgumentException>(() => form.Check(Parts)).Message;

        public static void ATypedFormIsCheckedRequiredPartsFilesAndFieldsAndUnknownParts()
        {
            var ok = new MultipartForm().File("file", "a.csv", "text/csv", new byte[0]);

            ok.Check(Parts);
            Check.Equal("multipart part file is required", Problem(new MultipartForm().Field("caption", "x")));
            Check.Equal("multipart part extra is not one of caption, file", Problem(ok.Field("extra", "x")));
            Check.Equal("multipart part file must be a file", Problem(new MultipartForm().Field("file", "x")));
            Check.Equal("multipart part caption is a text field, not a file", Problem(new MultipartForm().File("caption", "c.txt", "text/plain", new byte[0]).File("file", "a.csv", "text/csv", new byte[0])));
        }

        public static void AFileWithoutAContentTypeTakesTheOneItsPartDeclares()
        {
            Check.Equal("text/csv", new MultipartForm().File("file", "a.csv", null, new byte[0]).Check(Parts).Parts[0].ContentType);
            Check.Equal("text/plain", new MultipartForm().File("file", "a.csv", "text/plain", new byte[0]).Check(Parts).Parts[0].ContentType);
        }
    }
}
