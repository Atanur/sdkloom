// sdkloom C# kit: application/x-www-form-urlencoded request bodies.

using System;
using System.Collections.Generic;
using System.Linq;
using System.Text;

namespace Sdkloom.Runtime
{
    // @block       http.form
    // @summary     Encodes a model as an application/x-www-form-urlencoded body: fields under their wire names sorted by name, each as name=value percent-encoded like a query string, a list repeating its name, absent and null fields left out.
    // @versions    >=3
    // @source      [1] https://url.spec.whatwg.org/#concept-urlencoded-serializer
    // @quote       [1] "The application/x-www-form-urlencoded serializer, given tuples (a list of name-value tuples) and encoding (an encoding) with default UTF-8, runs these steps."
    // @source      [2] https://url.spec.whatwg.org/#application-x-www-form-urlencoded-percent-encode-set
    // @quote       [2] "The application/x-www-form-urlencoded percent-encode set contains all code points, except the ASCII alphanumeric, U+002A (*), U+002D (-), U+002E (.), and U+005F (_)."
    // @retrieved   2026-12-08
    // @tests       tests/FormTests.cs
    // @requirement SDKL-HTTP-007

    /// <summary>application/x-www-form-urlencoded request bodies.</summary>
    public static class FormBody
    {
        /// <summary>The Content-Type of a form body.</summary>
        public const string Type = "application/x-www-form-urlencoded";

        /// <summary>The form body for a model's JSON (an object of scalars and lists of scalars).</summary>
        public static byte[] Encode(Json value)
        {
            if (value.Kind != JsonKind.Object)
            {
                throw new SdkArgumentException("a form body must be an object");
            }

            var pairs = new List<string>();
            foreach (var field in value.Fields.OrderBy(field => field.Key, StringComparer.Ordinal))
            {
                var items = field.Value.Kind == JsonKind.Array ? field.Value.Items : new[] { field.Value };
                foreach (var item in items)
                {
                    if (item.Kind == JsonKind.Object || item.Kind == JsonKind.Array)
                    {
                        throw new SdkArgumentException("form field " + field.Key + " must be text, a number, a bool or a list of them");
                    }

                    if (!item.IsNull)
                    {
                        pairs.Add(Url.Form(field.Key) + "=" + Url.Form(Url.Scalar(item)));
                    }
                }
            }

            return Encoding.UTF8.GetBytes(string.Join("&", pairs));
        }
    }

    // @end
}
