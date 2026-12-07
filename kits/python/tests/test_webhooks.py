# @requirement SDKL-HOOK-001
from __future__ import absolute_import, division, unicode_literals

import hashlib
import hmac
import unittest

import support  # noqa: E402,F401 - puts the kit on the path

from sdkloom_runtime.webhooks import WebhookSignatureError, verify_webhook  # noqa: E402

STANDARD = {
    "header": "webhook-signature",
    "encoding": "base64",
    "prefix": "v1,",
    "separator": " ",
    "signed": "{webhook-id}.{webhook-timestamp}.{body}",
    "timestamp": {"header": "webhook-timestamp", "toleranceSeconds": 300},
    "secret": "base64",
    "secretPrefix": "whsec_",
}
SECRET = "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw"
BODY = '{"test": 2432232314}'
HEADERS = {"Webhook-Id": "msg_p5jXN8AQM9LWM0D4loKWxJek", "webhook-timestamp": "1614265330", "webhook-signature": "v1,bad v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE="}


class VerifyWebhookTests(unittest.TestCase):
    def test_verifies_the_standard_webhooks_example(self):
        verify_webhook(STANDARD, BODY, HEADERS, SECRET, 1614265330)
        verify_webhook(STANDARD, BODY.encode("utf-8"), HEADERS, SECRET, 1614265330 + 300)

    def test_refuses_changes_wrong_secrets_old_timestamps_and_missing_headers(self):
        cases = [
            (BODY.replace("2", "3"), HEADERS, SECRET, 1614265330, "no signature matches"),
            (BODY, HEADERS, "whsec_AAAA", 1614265330, "no signature matches"),
            (BODY, HEADERS, SECRET, 1614265330 + 301, "more than 300 s from now"),
            (BODY, {"webhook-timestamp": "1614265330"}, SECRET, 1614265330, "missing webhook-signature header"),
            (BODY, {"webhook-signature": "v1,x"}, SECRET, 1614265330, "missing or invalid webhook-timestamp header"),
        ]
        for body, headers, secret, now, message in cases:
            with self.assertRaisesRegex(WebhookSignatureError, message):
                verify_webhook(STANDARD, body, headers, secret, now)
        self.assertEqual(WebhookSignatureError.name, "WebhookSignatureError")

    def test_verifies_a_hex_signature_of_the_body_with_a_text_secret(self):
        github = {"header": "x-hub-signature-256", "encoding": "hex", "prefix": "sha256=", "signed": "{body}", "secret": "text"}
        body = '{"zen":"Design for failure."}'
        signature = "sha256=" + hmac.new(b"It is a secret", body.encode("utf-8"), hashlib.sha256).hexdigest()
        self.assertEqual(signature, "sha256=fb962995c1234ec94fb7a13c015a044d2d0ef7e076c0b619d419a8bf068cc218")

        verify_webhook(github, body, {"x-hub-signature-256": signature}, "It is a secret", 0)
        with self.assertRaises(WebhookSignatureError):
            verify_webhook(github, body, {"x-hub-signature-256": signature.replace("sha256=", "sha1=")}, "It is a secret", 0)

STRIPE = {
    "header": "stripe-signature",
    "encoding": "hex",
    "composite": {"separator": ",", "signatureKey": "v1"},
    "signed": "{@t}.{body}",
    "timestamp": {"key": "t", "toleranceSeconds": 300},
    "secret": "text",
}
STRIPE_BODY = '{"id":"evt_1"}'
LIVE = "t=1700000000,v1=8f7e473b20336a334b618226f0319d0ee3554cf629ab56844465b4530910ce21"
PREVIOUS = "t=1700000000,v1=05ef06fe3c42008abd51f061b6d4ba9978c831cf95e5e8988bc3209c62793cc0"
NO_MATCH = "no signature matches"


class RotationCompositeAndAlgorithmTests(unittest.TestCase):
    def test_reads_a_composite_header_with_any_v1_signature_and_ignores_other_versions(self):
        for header in (LIVE, LIVE + ",v0=deadbeef", LIVE.replace(",v1=", ",v1=00,v1="), LIVE.replace(",", ", ")):
            verify_webhook(STRIPE, STRIPE_BODY, {"Stripe-Signature": header}, "whsec_live", 1700000100)
        with self.assertRaisesRegex(WebhookSignatureError, NO_MATCH):
            verify_webhook(STRIPE, STRIPE_BODY, {"stripe-signature": LIVE.replace("v1=", "v0=")}, "whsec_live", 1700000000)

    def test_refuses_stale_composite_headers_missing_timestamps_changed_bodies_and_wrong_secrets(self):
        cases = [
            (LIVE, STRIPE_BODY, "whsec_live", 1700000301, "signed at 1700000000, more than 300 s from now"),
            (LIVE, STRIPE_BODY, "whsec_live", 1699999699, "more than 300 s from now"),
            (LIVE.replace("t=1700000000,", ""), STRIPE_BODY, "whsec_live", 1700000000, "missing or invalid t in the stripe-signature header"),
            (LIVE.replace("t=1700000000", "t=abc"), STRIPE_BODY, "whsec_live", 1700000000, "missing or invalid t in the stripe-signature header"),
            (LIVE, '{"id":"evt_2"}', "whsec_live", 1700000000, NO_MATCH),
            (LIVE, STRIPE_BODY, "whsec_other", 1700000000, NO_MATCH),
            (LIVE.replace("t=1700000000", "t=1700000200"), STRIPE_BODY, "whsec_live", 1700000200, NO_MATCH),
        ]
        for header, body, secret, now, message in cases:
            with self.assertRaisesRegex(WebhookSignatureError, message):
                verify_webhook(STRIPE, body, {"stripe-signature": header}, secret, now)
        with self.assertRaisesRegex(WebhookSignatureError, "missing stripe-signature header"):
            verify_webhook(STRIPE, STRIPE_BODY, {}, "whsec_live", 1700000000)

    def test_accepts_any_of_several_secrets_and_refuses_an_empty_list(self):
        headers = {"stripe-signature": PREVIOUS}
        verify_webhook(STRIPE, STRIPE_BODY, headers, ["whsec_live", "whsec_previous"], 1700000000)
        verify_webhook(STRIPE, STRIPE_BODY, headers, ("whsec_previous",), 1700000000)
        with self.assertRaisesRegex(WebhookSignatureError, NO_MATCH):
            verify_webhook(STRIPE, STRIPE_BODY, headers, ["whsec_live", "whsec_older"], 1700000000)
        with self.assertRaisesRegex(WebhookSignatureError, "no secret was given"):
            verify_webhook(STRIPE, STRIPE_BODY, headers, [], 1700000000)
        # A secret that is not valid base64 does not stop the others from being tried; alone it is reported.
        verify_webhook(STANDARD, BODY, HEADERS, ["whsec_not base64!", SECRET], 1614265330)
        with self.assertRaisesRegex(WebhookSignatureError, "the secret is not valid base64"):
            verify_webhook(STANDARD, BODY, HEADERS, "whsec_not base64!", 1614265330)
        with self.assertRaisesRegex(WebhookSignatureError, NO_MATCH):
            verify_webhook(STANDARD, BODY, HEADERS, ["whsec_not base64!", "whsec_AAAA"], 1614265330)

    def test_supports_hmac_sha1_and_sha512(self):
        body = '{"hello":"world"}'
        cases = [
            ("sha1", "hex", "sha1=", "3774a10b725bed2347928357a452df18e162e32e"),
            ("sha512", "base64", "v1,", "qQHCJbyb8cXvoBKlfG0c23lIIf7Wg0xy1gJ+LImHLG5LlH5tXEjnNOmT+GbqL9IcHHofNGAFvB96CAlFdxdB+A=="),
            ("sha512", "hex", "", "a901c225bc9bf1c5efa012a57c6d1cdb794821fed6834c72d6027e2c89872c6e4b947e6d5c48e734e993f866ea2fd21c1c7a1f346005bc1f7a080945771741f8"),
            ("sha256", "hex", "", "d5d644dccc0b0763243db8acd3c44bab4adda9a2511ed24f2ba86379ff0f8a66"),
        ]
        for algorithm, encoding, prefix, digest in cases:
            signature = {"algorithm": algorithm, "header": "x-signature", "encoding": encoding, "prefix": prefix, "signed": "{body}", "secret": "text"}
            verify_webhook(signature, body, {"x-signature": prefix + digest}, "s3cret", 0)
            with self.assertRaisesRegex(WebhookSignatureError, NO_MATCH):
                verify_webhook(signature, body, {"x-signature": prefix + digest}, "other", 0)
        # The algorithm matters: a SHA-256 signature does not verify as SHA-1 or SHA-512.
        for algorithm in ("sha1", "sha512"):
            signature = {"algorithm": algorithm, "header": "x-signature", "encoding": "hex", "prefix": "sha256=", "signed": "{body}", "secret": "text"}
            with self.assertRaisesRegex(WebhookSignatureError, NO_MATCH):
                verify_webhook(signature, body, {"x-signature": "sha256=d5d644dccc0b0763243db8acd3c44bab4adda9a2511ed24f2ba86379ff0f8a66"}, "s3cret", 0)
        with self.assertRaisesRegex(WebhookSignatureError, "unsupported signature algorithm md5"):
            verify_webhook({"algorithm": "md5", "header": "x", "encoding": "hex", "signed": "{body}", "secret": "text"}, body, {}, "s3cret", 0)


if __name__ == "__main__":
    unittest.main()
