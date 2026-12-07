// @requirement SDKL-HOOK-001
using System.Collections.Generic;
using System.Text;

namespace Sdkloom.Runtime.Tests
{
    public static class WebhooksTests
    {
        private static readonly WebhookSignature Standard = new WebhookSignature(null, "webhook-signature", "base64", "v1,", " ", null, null, "{webhook-id}.{webhook-timestamp}.{body}", "webhook-timestamp", null, 300, "base64", "whsec_");
        private const string Secret = "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw";
        private static readonly byte[] Body = Encoding.UTF8.GetBytes("{\"test\": 2432232314}");
        private static readonly Dictionary<string, string> Headers = new Dictionary<string, string>
        {
            ["Webhook-Id"] = "msg_p5jXN8AQM9LWM0D4loKWxJek",
            ["webhook-timestamp"] = "1614265330",
            ["webhook-signature"] = "v1,bad v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=",
        };

        public static void VerifiesTheStandardWebhooksExample()
        {
            Webhooks.Verify(Standard, Body, Headers, Secret, 1614265330);
            Webhooks.Verify(Standard, Body, Headers, Secret, 1614265330 + 300);
        }

        public static void RefusesChangesWrongSecretsOldTimestampsAndMissingHeaders()
        {
            var forged = Check.Throws<WebhookSignatureException>(() => Webhooks.Verify(Standard, Encoding.UTF8.GetBytes("{\"test\": 3432232314}"), Headers, Secret, 1614265330));
            Check.Equal("no signature matches: the webhook was not signed with this secret, or was changed after signing", forged.Message);
            Check.Equal("WebhookSignatureError", forged.Name);
            Check.Throws<WebhookSignatureException>(() => Webhooks.Verify(Standard, Body, Headers, "whsec_AAAA", 1614265330));
            Check.Equal("the webhook was signed at 1614265330, more than 300 s from now", Check.Throws<WebhookSignatureException>(() => Webhooks.Verify(Standard, Body, Headers, Secret, 1614265330 + 301)).Message);
            var onlySignature = new Dictionary<string, string> { ["webhook-signature"] = "v1,x" };
            Check.Equal("missing or invalid webhook-timestamp header", Check.Throws<WebhookSignatureException>(() => Webhooks.Verify(Standard, Body, onlySignature, Secret, 1614265330)).Message);
            Check.Equal("the secret is not valid base64", Check.Throws<WebhookSignatureException>(() => Webhooks.Verify(Standard, Body, Headers, "whsec_!!!", 1614265330)).Message);
        }

        public static void VerifiesAHexSignatureOfTheBodyWithATextSecret()
        {
            var github = new WebhookSignature(null, "x-hub-signature-256", "hex", "sha256=", null, null, null, "{body}", null, null, 0, "text", null);
            var body = Encoding.UTF8.GetBytes("{\"zen\":\"Design for failure.\"}");
            const string signature = "sha256=fb962995c1234ec94fb7a13c015a044d2d0ef7e076c0b619d419a8bf068cc218";
            Webhooks.Verify(github, body, new Dictionary<string, string> { ["X-Hub-Signature-256"] = signature }, "It is a secret", 0);
            Check.Throws<WebhookSignatureException>(() => Webhooks.Verify(github, body, new Dictionary<string, string> { ["x-hub-signature-256"] = signature.Replace("sha256=", "sha1=") }, "It is a secret", 0));
        }

        private static readonly WebhookSignature Stripe = new WebhookSignature(null, "stripe-signature", "hex", null, null, ",", "v1", "{@t}.{body}", null, "t", 300, "text", null);
        private static readonly byte[] StripeBody = Encoding.UTF8.GetBytes("{\"id\":\"evt_1\"}");
        private const string Live = "t=1700000000,v1=8f7e473b20336a334b618226f0319d0ee3554cf629ab56844465b4530910ce21";
        private const string Previous = "t=1700000000,v1=05ef06fe3c42008abd51f061b6d4ba9978c831cf95e5e8988bc3209c62793cc0";
        private const string NoMatch = "no signature matches: the webhook was not signed with this secret, or was changed after signing";

        private static Dictionary<string, string> StripeHeaders(string value) => new Dictionary<string, string> { ["Stripe-Signature"] = value };

        private static string Refused(WebhookSignature signature, byte[] body, string header, string secret, long now) =>
            Check.Throws<WebhookSignatureException>(() => Webhooks.Verify(signature, body, StripeHeaders(header), secret, now)).Message;

        public static void ReadsACompositeHeaderWithAnyV1SignatureAndIgnoresOtherVersions()
        {
            foreach (var header in new[] { Live, Live + ",v0=deadbeef", Live.Replace(",v1=", ",v1=00,v1="), Live.Replace(",", ", ") })
            {
                Webhooks.Verify(Stripe, StripeBody, StripeHeaders(header), "whsec_live", 1700000100);
            }
            Check.Equal(NoMatch, Refused(Stripe, StripeBody, Live.Replace("v1=", "v0="), "whsec_live", 1700000000));
        }

        public static void RefusesStaleCompositeHeadersMissingTimestampsChangedBodiesAndWrongSecrets()
        {
            Check.Equal("the webhook was signed at 1700000000, more than 300 s from now", Refused(Stripe, StripeBody, Live, "whsec_live", 1700000301));
            Check.Equal("the webhook was signed at 1700000000, more than 300 s from now", Refused(Stripe, StripeBody, Live, "whsec_live", 1699999699));
            Check.Equal("missing or invalid t in the stripe-signature header", Refused(Stripe, StripeBody, Live.Replace("t=1700000000,", ""), "whsec_live", 1700000000));
            Check.Equal("missing or invalid t in the stripe-signature header", Refused(Stripe, StripeBody, Live.Replace("t=1700000000", "t=abc"), "whsec_live", 1700000000));
            Check.Equal(NoMatch, Refused(Stripe, Encoding.UTF8.GetBytes("{\"id\":\"evt_2\"}"), Live, "whsec_live", 1700000000));
            Check.Equal(NoMatch, Refused(Stripe, StripeBody, Live, "whsec_other", 1700000000));
            Check.Equal(NoMatch, Refused(Stripe, StripeBody, Live.Replace("t=1700000000", "t=1700000200"), "whsec_live", 1700000200));
            Check.Equal("missing stripe-signature header", Check.Throws<WebhookSignatureException>(() => Webhooks.Verify(Stripe, StripeBody, new Dictionary<string, string>(), "whsec_live", 1700000000)).Message);
        }

        public static void AcceptsAnyOfSeveralSecrets()
        {
            Webhooks.Verify(Stripe, StripeBody, StripeHeaders(Previous), new[] { "whsec_live", "whsec_previous" }, 1700000000);
            Webhooks.Verify(Stripe, StripeBody, StripeHeaders(Previous), new List<string> { "whsec_previous" }, 1700000000);
            Check.Equal(NoMatch, Check.Throws<WebhookSignatureException>(() => Webhooks.Verify(Stripe, StripeBody, StripeHeaders(Previous), new[] { "whsec_live", "whsec_older" }, 1700000000)).Message);
            Check.Equal("no secret was given to verify the webhook with", Check.Throws<WebhookSignatureException>(() => Webhooks.Verify(Stripe, StripeBody, StripeHeaders(Previous), new string[0], 1700000000)).Message);
            // A secret that is not valid base64 does not stop the others from being tried; alone it is reported.
            Webhooks.Verify(Standard, Body, Headers, new[] { "whsec_not base64!", Secret }, 1614265330);
            Check.Equal("the secret is not valid base64", Check.Throws<WebhookSignatureException>(() => Webhooks.Verify(Standard, Body, Headers, "whsec_not base64!", 1614265330)).Message);
            Check.Equal(NoMatch, Check.Throws<WebhookSignatureException>(() => Webhooks.Verify(Standard, Body, Headers, new[] { "whsec_not base64!", "whsec_AAAA" }, 1614265330)).Message);
        }

        public static void SupportsHmacSha1AndSha512()
        {
            var body = Encoding.UTF8.GetBytes("{\"hello\":\"world\"}");
            var cases = new[]
            {
                new[] { "sha1", "hex", "sha1=", "3774a10b725bed2347928357a452df18e162e32e" },
                new[] { "sha512", "base64", "v1,", "qQHCJbyb8cXvoBKlfG0c23lIIf7Wg0xy1gJ+LImHLG5LlH5tXEjnNOmT+GbqL9IcHHofNGAFvB96CAlFdxdB+A==" },
                new[] { "sha512", "hex", "", "a901c225bc9bf1c5efa012a57c6d1cdb794821fed6834c72d6027e2c89872c6e4b947e6d5c48e734e993f866ea2fd21c1c7a1f346005bc1f7a080945771741f8" },
                new[] { "sha256", "hex", "", "d5d644dccc0b0763243db8acd3c44bab4adda9a2511ed24f2ba86379ff0f8a66" },
            };
            foreach (var item in cases)
            {
                var signature = new WebhookSignature(item[0], "x-signature", item[1], item[2], null, null, null, "{body}", null, null, 0, "text", null);
                var headers = new Dictionary<string, string> { ["x-signature"] = item[2] + item[3] };
                Webhooks.Verify(signature, body, headers, "s3cret", 0);
                Check.Equal(NoMatch, Check.Throws<WebhookSignatureException>(() => Webhooks.Verify(signature, body, headers, "other", 0)).Message);
            }
            // The algorithm matters: a SHA-256 signature does not verify as SHA-1 or SHA-512.
            foreach (var algorithm in new[] { "sha1", "sha512" })
            {
                var signature = new WebhookSignature(algorithm, "x-signature", "hex", "sha256=", null, null, null, "{body}", null, null, 0, "text", null);
                var headers = new Dictionary<string, string> { ["x-signature"] = "sha256=d5d644dccc0b0763243db8acd3c44bab4adda9a2511ed24f2ba86379ff0f8a66" };
                Check.Equal(NoMatch, Check.Throws<WebhookSignatureException>(() => Webhooks.Verify(signature, body, headers, "s3cret", 0)).Message);
            }
            var unknown = new WebhookSignature("md5", "x-signature", "hex", null, null, null, null, "{body}", null, null, 0, "text", null);
            Check.Equal("unsupported signature algorithm md5", Check.Throws<WebhookSignatureException>(() => Webhooks.Verify(unknown, body, new Dictionary<string, string>(), "s3cret", 0)).Message);
        }
    }
}
