// sdkloom C# kit: verifying the signature of a webhook the API sent.

using System;
using System.Collections.Generic;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;

namespace Sdkloom.Runtime
{
    // @block       webhooks.verify
    // @summary     Verifies a webhook's HMAC signature (SHA-1, SHA-256 or SHA-512) as the definition describes it (signed text from the body, headers and composite-header parameters; several signatures in one header, or a composite header like Stripe's t=...,v1=...; an optional timestamp tolerance against replays; one secret or a list of them for rotation), comparing in constant time, and throws WebhookSignatureException.
    // @versions    >=3
    // @source      [1] https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md
    // @quote       [1] "When verifying symmetric signatures, use a constant time comparison function to compare the calculated with the expected signature."
    // @quote       [1] "The signature header is a space delimited list of signatures associated with this webhook."
    // @source      [2] https://learn.microsoft.com/en-us/dotnet/api/system.security.cryptography.cryptographicoperations.fixedtimeequals
    // @quote       [2] "Determines the equality of two byte sequences in an amount of time that depends on the length of the sequences, but not their values."
    // @source      [3] https://docs.stripe.com/webhooks
    // @quote       [3] "To mitigate such attacks, Stripe includes a timestamp in the Stripe-Signature header."
    // @retrieved   2026-12-05
    // @tests       tests/WebhooksTests.cs
    // @requirement SDKL-HOOK-001

    /// <summary>How a webhook is signed; the same fields as the definition's hmacSignature(). Null for absent options.</summary>
    public sealed class WebhookSignature
    {
        /// <param name="algorithm">"sha1", "sha256" or "sha512"; null is "sha256".</param>
        /// <param name="header">The signature header.</param>
        /// <param name="encoding">"hex" or "base64".</param>
        /// <param name="prefix">What each signature in the header starts with.</param>
        /// <param name="separator">Separates several signatures in the header.</param>
        /// <param name="compositeSeparator">Separates the key=value parameters of a composite header such as Stripe's t=...,v1=...; null otherwise.</param>
        /// <param name="signatureKey">The composite parameter that holds a signature.</param>
        /// <param name="signed">The signed text, e.g. "{webhook-id}.{webhook-timestamp}.{body}" or, with a composite header, "{@t}.{body}".</param>
        /// <param name="timestampHeader">The header that holds the timestamp; null when there is none or it is a composite parameter.</param>
        /// <param name="timestampKey">The composite parameter that holds the timestamp; null otherwise.</param>
        /// <param name="toleranceSeconds">How many seconds the timestamp may differ from now.</param>
        /// <param name="secret">"text" or "base64".</param>
        /// <param name="secretPrefix">Removed from the secret before it is used.</param>
        public WebhookSignature(string? algorithm, string header, string encoding, string? prefix, string? separator, string? compositeSeparator, string? signatureKey, string signed, string? timestampHeader, string? timestampKey, long toleranceSeconds, string secret, string? secretPrefix)
        {
            Algorithm = algorithm ?? "sha256";
            Header = header;
            Encoding = encoding;
            Prefix = prefix ?? "";
            Separator = separator;
            CompositeSeparator = compositeSeparator;
            SignatureKey = signatureKey;
            Signed = signed;
            TimestampHeader = timestampHeader;
            TimestampKey = timestampKey;
            ToleranceSeconds = toleranceSeconds;
            Secret = secret;
            SecretPrefix = secretPrefix;
        }

        public string Algorithm { get; }
        public string Header { get; }
        public string Encoding { get; }
        public string Prefix { get; }
        public string? Separator { get; }
        public string? CompositeSeparator { get; }
        public string? SignatureKey { get; }
        public string Signed { get; }
        public string? TimestampHeader { get; }
        public string? TimestampKey { get; }
        public long ToleranceSeconds { get; }
        public string Secret { get; }
        public string? SecretPrefix { get; }
    }

    /// <summary>The webhook was not signed with the secret, or is too old or too new.</summary>
    public sealed class WebhookSignatureException : SdkException
    {
        public WebhookSignatureException(string message)
            : base(message)
        {
        }

        public override string Name => "WebhookSignatureError";
    }

    /// <summary>Verifies webhook signatures.</summary>
    public static class Webhooks
    {
        private static readonly Regex Placeholder = new Regex(@"\{([^{}]*)\}", RegexOptions.CultureInvariant);
        private static readonly Regex Timestamp = new Regex("^[0-9]{1,15}$", RegexOptions.CultureInvariant);

        private static string? Find(IEnumerable<KeyValuePair<string, string>> headers, string name)
        {
            foreach (var entry in headers)
            {
                if (string.Equals(entry.Key, name, StringComparison.OrdinalIgnoreCase))
                {
                    return entry.Value;
                }
            }
            return null;
        }

        private static void CheckTimestamp(string? stamp, string label, long toleranceSeconds, long nowSeconds)
        {
            var trimmed = (stamp ?? "").Trim();
            if (!Timestamp.IsMatch(trimmed))
            {
                throw new WebhookSignatureException($"missing or invalid {label}");
            }
            if (Math.Abs(nowSeconds - long.Parse(trimmed, System.Globalization.CultureInfo.InvariantCulture)) > toleranceSeconds)
            {
                throw new WebhookSignatureException($"the webhook was signed at {trimmed}, more than {toleranceSeconds} s from now");
            }
        }

        /// <summary>The key=value parameters of a composite header, in order; items without "=" are ignored.</summary>
        private static List<KeyValuePair<string, string>> Parameters(string given, string separator)
        {
            var parameters = new List<KeyValuePair<string, string>>();
            foreach (var item in given.Split(new[] { separator }, StringSplitOptions.None))
            {
                var at = item.IndexOf('=');
                if (at >= 0)
                {
                    parameters.Add(new KeyValuePair<string, string>(item.Substring(0, at).Trim(), item.Substring(at + 1).Trim()));
                }
            }
            return parameters;
        }

        private static string? Parameter(List<KeyValuePair<string, string>> parameters, string key)
        {
            foreach (var entry in parameters)
            {
                if (entry.Key == key)
                {
                    return entry.Value;
                }
            }
            return null;
        }

        private static byte[] Hmac(string algorithm, byte[] key, byte[] message)
        {
            HMAC hmac;
            switch (algorithm)
            {
                case "sha1":
                    hmac = new HMACSHA1(key);
                    break;
                case "sha256":
                    hmac = new HMACSHA256(key);
                    break;
                case "sha512":
                    hmac = new HMACSHA512(key);
                    break;
                default:
                    throw new WebhookSignatureException($"unsupported signature algorithm {algorithm}");
            }
            using (hmac)
            {
                return hmac.ComputeHash(message);
            }
        }

        /// <summary>Like <see cref="Verify(WebhookSignature, byte[], IEnumerable{KeyValuePair{string, string}}, IEnumerable{string}, long)"/> with one secret.</summary>
        public static void Verify(WebhookSignature signature, byte[] body, IEnumerable<KeyValuePair<string, string>> headers, string secret, long nowSeconds)
        {
            Verify(signature, body, headers, new[] { secret }, nowSeconds);
        }

        /// <summary>
        /// Throws WebhookSignatureException unless one of the header's signatures is the HMAC of the signed text for one of the
        /// secrets, made in time. Pass the current and previous secrets while the sender rotates its secret.
        /// </summary>
        public static void Verify(WebhookSignature signature, byte[] body, IEnumerable<KeyValuePair<string, string>> headers, IEnumerable<string> secrets, long nowSeconds)
        {
            var secretList = secrets.ToList();
            if (secretList.Count == 0)
            {
                throw new WebhookSignatureException("no secret was given to verify the webhook with");
            }
            if (signature.Algorithm != "sha1" && signature.Algorithm != "sha256" && signature.Algorithm != "sha512")
            {
                throw new WebhookSignatureException($"unsupported signature algorithm {signature.Algorithm}");
            }
            if (signature.TimestampHeader != null)
            {
                CheckTimestamp(Find(headers, signature.TimestampHeader), $"{signature.TimestampHeader} header", signature.ToleranceSeconds, nowSeconds);
            }
            var given = Find(headers, signature.Header) ?? throw new WebhookSignatureException($"missing {signature.Header} header");
            var parts = signature.CompositeSeparator == null ? new List<KeyValuePair<string, string>>() : Parameters(given, signature.CompositeSeparator);
            if (signature.TimestampKey != null)
            {
                CheckTimestamp(Parameter(parts, signature.TimestampKey), $"{signature.TimestampKey} in the {signature.Header} header", signature.ToleranceSeconds, nowSeconds);
            }
            var message = new List<byte>();
            var last = 0;
            foreach (Match match in Placeholder.Matches(signature.Signed))
            {
                message.AddRange(System.Text.Encoding.UTF8.GetBytes(signature.Signed.Substring(last, match.Index - last)));
                var name = match.Groups[1].Value;
                if (name == "body")
                {
                    message.AddRange(body);
                }
                else if (name.StartsWith("@", StringComparison.Ordinal))
                {
                    var found = Parameter(parts, name.Substring(1)) ?? throw new WebhookSignatureException($"missing {name.Substring(1)} in the {signature.Header} header");
                    message.AddRange(System.Text.Encoding.UTF8.GetBytes(found));
                }
                else
                {
                    message.AddRange(System.Text.Encoding.UTF8.GetBytes(Find(headers, name) ?? throw new WebhookSignatureException($"missing {name} header")));
                }
                last = match.Index + match.Length;
            }
            message.AddRange(System.Text.Encoding.UTF8.GetBytes(signature.Signed.Substring(last)));
            var signedText = message.ToArray();
            var candidates = new List<string>();
            if (signature.CompositeSeparator != null)
            {
                foreach (var entry in parts)
                {
                    if (entry.Key == signature.SignatureKey)
                    {
                        candidates.Add(entry.Value);
                    }
                }
            }
            else
            {
                foreach (var piece in signature.Separator == null ? new[] { given } : given.Split(new[] { signature.Separator }, StringSplitOptions.None))
                {
                    if (piece.StartsWith(signature.Prefix, StringComparison.Ordinal))
                    {
                        candidates.Add(piece.Substring(signature.Prefix.Length));
                    }
                }
            }
            var matched = false;
            var unusable = 0;
            foreach (var text in secretList)
            {
                var keyText = signature.SecretPrefix != null && text.StartsWith(signature.SecretPrefix, StringComparison.Ordinal) ? text.Substring(signature.SecretPrefix.Length) : text;
                byte[] key;
                try
                {
                    key = signature.Secret == "base64" ? Convert.FromBase64String(keyText) : System.Text.Encoding.UTF8.GetBytes(keyText);
                }
                catch (FormatException)
                {
                    unusable++;
                    continue;
                }
                var digest = Hmac(signature.Algorithm, key, signedText);
                var expected = System.Text.Encoding.ASCII.GetBytes(signature.Encoding == "hex" ? Hex(digest) : Convert.ToBase64String(digest));
                foreach (var candidate in candidates)
                {
                    // FixedTimeEquals compares in constant time; every candidate is compared with every secret.
                    matched |= CryptographicOperations.FixedTimeEquals(System.Text.Encoding.UTF8.GetBytes(candidate), expected);
                }
            }
            if (matched)
            {
                return;
            }
            if (unusable == secretList.Count)
            {
                throw new WebhookSignatureException("the secret is not valid base64");
            }
            throw new WebhookSignatureException("no signature matches: the webhook was not signed with this secret, or was changed after signing");
        }

        private static string Hex(byte[] bytes)
        {
            var text = new StringBuilder(bytes.Length * 2);
            foreach (var value in bytes)
            {
                text.Append(value.ToString("x2", System.Globalization.CultureInfo.InvariantCulture));
            }
            return text.ToString();
        }
    }

    // @end
}
