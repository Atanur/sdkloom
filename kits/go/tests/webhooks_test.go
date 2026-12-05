// @requirement SDKL-HOOK-001
package sdkruntime

import (
	"errors"
	"net/http"
	"testing"
)

var standard = WebhookSignature{Header: "webhook-signature", Encoding: "base64", Prefix: "v1,", Separator: " ", Signed: "{webhook-id}.{webhook-timestamp}.{body}", TimestampHeader: "webhook-timestamp", ToleranceSeconds: 300, Secret: "base64", SecretPrefix: "whsec_"}

const standardSecret = "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw"

func standardHeaders() http.Header {
	headers := http.Header{}
	headers.Set("Webhook-Id", "msg_p5jXN8AQM9LWM0D4loKWxJek")
	headers.Set("webhook-timestamp", "1614265330")
	headers.Set("webhook-signature", "v1,bad v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=")
	return headers
}

func wantSignatureError(t *testing.T, err error, message string) {
	t.Helper()
	var signatureErr *WebhookSignatureError
	if !errors.As(err, &signatureErr) {
		t.Fatalf("want *WebhookSignatureError, got %v", err)
	}
	if message != "" && signatureErr.Message != message {
		t.Fatalf("message = %q, want %q", signatureErr.Message, message)
	}
}

func TestVerifyWebhookAcceptsTheStandardWebhooksExample(t *testing.T) {
	body := []byte(`{"test": 2432232314}`)
	for _, now := range []int64{1614265330, 1614265330 + 300} {
		if err := VerifyWebhook(standard, body, standardHeaders(), standardSecret, now); err != nil {
			t.Fatalf("now %d: %v", now, err)
		}
	}
}

func TestVerifyWebhookRefusesChangesWrongSecretsOldTimestampsAndMissingHeaders(t *testing.T) {
	body := []byte(`{"test": 2432232314}`)
	wantSignatureError(t, VerifyWebhook(standard, []byte(`{"test": 3432232314}`), standardHeaders(), standardSecret, 1614265330), "no signature matches: the webhook was not signed with this secret, or was changed after signing")
	wantSignatureError(t, VerifyWebhook(standard, body, standardHeaders(), "whsec_AAAA", 1614265330), "")
	wantSignatureError(t, VerifyWebhook(standard, body, standardHeaders(), standardSecret, 1614265330+301), "the webhook was signed at 1614265330, more than 300 s from now")
	only := http.Header{}
	only.Set("webhook-signature", "v1,x")
	wantSignatureError(t, VerifyWebhook(standard, body, only, standardSecret, 1614265330), "missing or invalid webhook-timestamp header")
}

func TestVerifyWebhookChecksAHexSignatureOfTheBodyWithATextSecret(t *testing.T) {
	github := WebhookSignature{Header: "x-hub-signature-256", Encoding: "hex", Prefix: "sha256=", Signed: "{body}", Secret: "text"}
	body := []byte(`{"zen":"Design for failure."}`)
	headers := http.Header{}
	headers.Set("x-hub-signature-256", "sha256=fb962995c1234ec94fb7a13c015a044d2d0ef7e076c0b619d419a8bf068cc218")
	if err := VerifyWebhook(github, body, headers, "It is a secret", 0); err != nil {
		t.Fatal(err)
	}
	headers.Set("x-hub-signature-256", "sha1=fb962995c1234ec94fb7a13c015a044d2d0ef7e076c0b619d419a8bf068cc218")
	wantSignatureError(t, VerifyWebhook(github, body, headers, "It is a secret", 0), "")
}
