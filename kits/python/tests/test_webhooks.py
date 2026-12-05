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


if __name__ == "__main__":
    unittest.main()
