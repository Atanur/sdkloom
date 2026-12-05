// sdkloom C# kit: verifying the signature of a webhook the API sent.

using System;
using System.Collections.Generic;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;

namespace Sdkloom.Runtime
{
    // @block       webhooks.verify
    // @summary     Verifies a webhook's HMAC-SHA256 signature as the definition describes it (signed text from the body and headers, several signatures in one header, an optional timestamp tolerance against replays), comparing in constant time, and throws WebhookSignatureException.
    // @versions    >=3
    // @source      [1] https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md
    // @quote       [1] "When verifying symmetric signatures, use a constant time comparison function to compare the calculated with the expected signature."
    // @quote       [1] "The signature header is a space delimited list of signatures associated with this webhook."
    // @source      [2] https://learn.microsoft.com/en-us/dotnet/api/system.security.cryptography.cryptographicoperations.fixedtimeequals
    // @quote       [2] "Determines the equality of two byte sequences in an amount of time that depends on the length of the sequences, but not their values."
    // @retrieved   2026-12-05
    // @tests       tests/WebhooksTests.cs
    // @requirement SDKL-HOOK-001

    /// <summary>How a webhook is signed; the same fields as the definition's hmacSignature(). Null for absent options.</summary>
    public sealed class WebhookSignature
    {
        public WebhookSignature(string header, string encoding, string? prefix, string? separator, string signed, string? timestampHeader, long toleranceSeconds, string secret, string? secretPrefix)
        {
            Header = header;
            Encoding = encoding;
            Prefix = prefix ?? "";
            Separator = separator;
            Signed = signed;
            TimestampHeader = timestampHeader;
            ToleranceSeconds = toleranceSeconds;
            Secret = secret;
            SecretPrefix = secretPrefix;
        }

        public string Header { get; }
        public string Encoding { get; }
        public string Prefix { get; }
        public string? Separator { get; }
        public string Signed { get; }
        public string? TimestampHeader { get; }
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

        /// <summary>Throws WebhookSignatureException unless one of the header's signatures is the HMAC of the signed text, made in time.</summary>
        public static void Verify(WebhookSignature signature, byte[] body, IEnumerable<KeyValuePair<string, string>> headers, string secret, long nowSeconds)
        {
            if (signature.TimestampHeader != null)
            {
                var stamp = (Find(headers, signature.TimestampHeader) ?? "").Trim();
                if (!Timestamp.IsMatch(stamp))
                {
                    throw new WebhookSignatureException($"missing or invalid {signature.TimestampHeader} header");
                }
                if (Math.Abs(nowSeconds - long.Parse(stamp, System.Globalization.CultureInfo.InvariantCulture)) > signature.ToleranceSeconds)
                {
                    throw new WebhookSignatureException($"the webhook was signed at {stamp}, more than {signature.ToleranceSeconds} s from now");
                }
            }
            var given = Find(headers, signature.Header) ?? throw new WebhookSignatureException($"missing {signature.Header} header");
            var message = new List<byte>();
            var last = 0;
            foreach (Match match in Placeholder.Matches(signature.Signed))
            {
                message.AddRange(System.Text.Encoding.UTF8.GetBytes(signature.Signed.Substring(last, match.Index - last)));
                var name = match.Groups[1].Value;
                message.AddRange(name == "body" ? body : System.Text.Encoding.UTF8.GetBytes(Find(headers, name) ?? throw new WebhookSignatureException($"missing {name} header")));
                last = match.Index + match.Length;
            }
            message.AddRange(System.Text.Encoding.UTF8.GetBytes(signature.Signed.Substring(last)));
            var keyText = signature.SecretPrefix != null && secret.StartsWith(signature.SecretPrefix, StringComparison.Ordinal) ? secret.Substring(signature.SecretPrefix.Length) : secret;
            byte[] key;
            try
            {
                key = signature.Secret == "base64" ? Convert.FromBase64String(keyText) : System.Text.Encoding.UTF8.GetBytes(keyText);
            }
            catch (FormatException)
            {
                throw new WebhookSignatureException("the secret is not valid base64");
            }
            byte[] digest;
            using (var hmac = new HMACSHA256(key))
            {
                digest = hmac.ComputeHash(message.ToArray());
            }
            var expected = System.Text.Encoding.ASCII.GetBytes(signature.Encoding == "hex" ? Hex(digest) : Convert.ToBase64String(digest));
            var candidates = signature.Separator == null ? new[] { given } : given.Split(new[] { signature.Separator }, StringSplitOptions.None);
            var matched = false;
            foreach (var candidate in candidates)
            {
                if (candidate.StartsWith(signature.Prefix, StringComparison.Ordinal))
                {
                    matched |= CryptographicOperations.FixedTimeEquals(System.Text.Encoding.UTF8.GetBytes(candidate.Substring(signature.Prefix.Length)), expected);
                }
            }
            if (!matched)
            {
                throw new WebhookSignatureException("no signature matches: the webhook was not signed with this secret, or was changed after signing");
            }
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
