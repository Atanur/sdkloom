// sdkloom C# kit: multipart/form-data request bodies.

using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;

namespace Sdkloom.Runtime
{
    // @block       http.multipart
    // @summary     A multipart/form-data body (RFC 7578) built from text fields and files, immutable; encoded with a random boundary, one part per field with a Content-Disposition naming it (and the file name for files), quotes and line breaks in names percent-encoded.
    // @versions    >=3
    // @source      [1] https://www.rfc-editor.org/rfc/rfc7578#section-4.2
    // @quote       [1] "Each part MUST contain a Content-Disposition header field"
    // @source      [2] https://www.rfc-editor.org/rfc/rfc7578#section-4.1
    // @quote       [2] "As with other multipart types, the parts are delimited with a boundary delimiter"
    // @retrieved   2026-12-06
    // @tests       tests/MultipartTests.cs
    // @requirement SDKL-HTTP-005
    // @requirement SDKL-HTTP-013

    /// <summary>A text field, or a file when Filename is set.</summary>
    public sealed class MultipartPart
    {
        public MultipartPart(string name, byte[] value, string? filename = null, string? contentType = null)
        {
            Name = name;
            Value = value;
            Filename = filename;
            ContentType = contentType;
        }

        public string Name { get; }

        public byte[] Value { get; }

        public string? Filename { get; }

        public string? ContentType { get; }
    }

    /// <summary>One named part of a typed multipart body: a text field or a file, required unless Optional; ContentType is what a file takes when the form gives none.</summary>
    public sealed class PartSpec
    {
        public PartSpec(string name, bool file, bool optional, string? contentType = null)
        {
            Name = name;
            File = file;
            Optional = optional;
            ContentType = contentType;
        }

        public string Name { get; }

        public bool File { get; }

        public bool Optional { get; }

        public string? ContentType { get; }
    }

    /// <summary>Text fields and files in order: new MultipartForm().Field("title", "Q4").File("report", "q4.pdf", "application/pdf", data).</summary>
    public sealed class MultipartForm
    {
        public MultipartForm()
            : this(Array.Empty<MultipartPart>())
        {
        }

        private MultipartForm(IReadOnlyList<MultipartPart> parts)
        {
            Parts = parts;
        }

        public IReadOnlyList<MultipartPart> Parts { get; }

        /// <summary>A copy with a text field added.</summary>
        public MultipartForm Field(string name, string value) => With(new MultipartPart(name, Encoding.UTF8.GetBytes(value)));

        /// <summary>A copy with a file added.</summary>
        public MultipartForm File(string name, string filename, string? contentType, byte[] data) => With(new MultipartPart(name, (byte[])data.Clone(), filename, contentType));

        /// <summary>
        /// Checks the form against the parts its operation names: every part must be named, a required one present, a text
        /// field without a file name and a file with one; each problem is an SdkArgumentException. Returns the form with the
        /// declared content type on files that have none.
        /// </summary>
        public MultipartForm Check(IReadOnlyList<PartSpec> specs)
        {
            var checkedParts = new List<MultipartPart>();
            foreach (var part in Parts)
            {
                var spec = specs.FirstOrDefault(entry => entry.Name == part.Name)
                    ?? throw new SdkArgumentException("multipart part " + part.Name + " is not one of " + string.Join(", ", specs.Select(entry => entry.Name)));
                if (spec.File && part.Filename == null)
                {
                    throw new SdkArgumentException("multipart part " + part.Name + " must be a file");
                }

                if (!spec.File && part.Filename != null)
                {
                    throw new SdkArgumentException("multipart part " + part.Name + " is a text field, not a file");
                }

                checkedParts.Add(part.Filename != null && part.ContentType == null ? new MultipartPart(part.Name, part.Value, part.Filename, spec.ContentType) : part);
            }

            var missing = specs.FirstOrDefault(spec => !spec.Optional && !Parts.Any(part => part.Name == spec.Name));
            if (missing != null)
            {
                throw new SdkArgumentException("multipart part " + missing.Name + " is required");
            }

            return new MultipartForm(checkedParts);
        }

        private MultipartForm With(MultipartPart part) => new MultipartForm(Parts.Concat(new[] { part }).ToArray());

        private static string Quoted(string text) => "\"" + text.Replace("\"", "%22").Replace("\r", "%0D").Replace("\n", "%0A") + "\"";

        /// <summary>The body for this boundary.</summary>
        public byte[] Encode(string boundary)
        {
            using var output = new MemoryStream();
            void Write(string text)
            {
                var bytes = Encoding.UTF8.GetBytes(text);
                output.Write(bytes, 0, bytes.Length);
            }

            foreach (var part in Parts)
            {
                Write("--" + boundary + "\r\nContent-Disposition: form-data; name=" + Quoted(part.Name));
                if (part.Filename != null)
                {
                    Write("; filename=" + Quoted(part.Filename) + "\r\nContent-Type: " + (part.ContentType ?? "application/octet-stream"));
                }

                Write("\r\n\r\n");
                output.Write(part.Value, 0, part.Value.Length);
                Write("\r\n");
            }

            Write("--" + boundary + "--\r\n");
            return output.ToArray();
        }

        /// <summary>The body with a random boundary; the client reads the boundary back from its first line.</summary>
        public byte[] ToBody() => Encode("sdkloom-" + Js.RandomUuid());

        /// <summary>The boundary of an encoded body: its first line without the leading "--" (and the trailing "--" of an empty form).</summary>
        public static string BoundaryOf(byte[] body)
        {
            var end = Array.IndexOf(body, (byte)'\r');
            var first = Encoding.UTF8.GetString(body, 0, end < 0 ? body.Length : end);
            first = first.StartsWith("--", StringComparison.Ordinal) ? first.Substring(2) : first;
            return first.EndsWith("--", StringComparison.Ordinal) ? first.Substring(0, first.Length - 2) : first;
        }
    }

    // @end
}
