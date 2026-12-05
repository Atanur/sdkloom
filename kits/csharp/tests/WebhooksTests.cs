// @requirement SDKL-HOOK-001
using System.Collections.Generic;
using System.Text;

namespace Sdkloom.Runtime.Tests
{
    public static class WebhooksTests
    {
        private static readonly WebhookSignature Standard = new WebhookSignature("webhook-signature", "base64", "v1,", " ", "{webhook-id}.{webhook-timestamp}.{body}", "webhook-timestamp", 300, "base64", "whsec_");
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
            var github = new WebhookSignature("x-hub-signature-256", "hex", "sha256=", null, "{body}", null, 0, "text", null);
            var body = Encoding.UTF8.GetBytes("{\"zen\":\"Design for failure.\"}");
            const string signature = "sha256=fb962995c1234ec94fb7a13c015a044d2d0ef7e076c0b619d419a8bf068cc218";
            Webhooks.Verify(github, body, new Dictionary<string, string> { ["X-Hub-Signature-256"] = signature }, "It is a secret", 0);
            Check.Throws<WebhookSignatureException>(() => Webhooks.Verify(github, body, new Dictionary<string, string> { ["x-hub-signature-256"] = signature.Replace("sha256=", "sha1=") }, "It is a secret", 0));
        }
    }
}
