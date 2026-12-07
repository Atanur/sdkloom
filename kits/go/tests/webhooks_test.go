// @requirement SDKL-HOOK-001
package sdkruntime

import (
	"crypto/hmac"
	"encoding/hex"
	"errors"
	"net/http"
	"strings"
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

var stripe = WebhookSignature{Header: "stripe-signature", Encoding: "hex", CompositeSeparator: ",", SignatureKey: "v1", Signed: "{@t}.{body}", TimestampKey: "t", ToleranceSeconds: 300, Secret: "text"}

const (
	stripeBody = `{"id":"evt_1"}`
	liveHeader = "t=1700000000,v1=8f7e473b20336a334b618226f0319d0ee3554cf629ab56844465b4530910ce21"
	prevHeader = "t=1700000000,v1=05ef06fe3c42008abd51f061b6d4ba9978c831cf95e5e8988bc3209c62793cc0"
)

func stripeHeaders(value string) http.Header {
	headers := http.Header{}
	headers.Set("Stripe-Signature", value)
	return headers
}

func TestVerifyWebhookReadsACompositeHeaderWithAnyV1SignatureAndIgnoresOtherVersions(t *testing.T) {
	body := []byte(stripeBody)
	for name, header := range map[string]string{
		"plain":       liveHeader,
		"v0 ignored":  liveHeader + ",v0=deadbeef",
		"another v1":  strings.Replace(liveHeader, ",v1=", ",v1=00,v1=", 1),
		"with spaces": strings.Replace(liveHeader, ",", ", ", -1),
	} {
		if err := VerifyWebhook(stripe, body, stripeHeaders(header), "whsec_live", 1700000100); err != nil {
			t.Fatalf("%s: %v", name, err)
		}
	}
	wantSignatureError(t, VerifyWebhook(stripe, body, stripeHeaders(strings.Replace(liveHeader, "v1=", "v0=", 1)), "whsec_live", 1700000000), "no signature matches: the webhook was not signed with this secret, or was changed after signing")
}

func TestVerifyWebhookRefusesStaleCompositeHeadersMissingTimestampsChangedBodiesAndWrongSecrets(t *testing.T) {
	body := []byte(stripeBody)
	wantSignatureError(t, VerifyWebhook(stripe, body, stripeHeaders(liveHeader), "whsec_live", 1700000301), "the webhook was signed at 1700000000, more than 300 s from now")
	wantSignatureError(t, VerifyWebhook(stripe, body, stripeHeaders(liveHeader), "whsec_live", 1699999699), "the webhook was signed at 1700000000, more than 300 s from now")
	wantSignatureError(t, VerifyWebhook(stripe, body, stripeHeaders(strings.Replace(liveHeader, "t=1700000000,", "", 1)), "whsec_live", 1700000000), "missing or invalid t in the stripe-signature header")
	wantSignatureError(t, VerifyWebhook(stripe, body, stripeHeaders(strings.Replace(liveHeader, "t=1700000000", "t=abc", 1)), "whsec_live", 1700000000), "missing or invalid t in the stripe-signature header")
	wantSignatureError(t, VerifyWebhook(stripe, []byte(`{"id":"evt_2"}`), stripeHeaders(liveHeader), "whsec_live", 1700000000), "no signature matches: the webhook was not signed with this secret, or was changed after signing")
	wantSignatureError(t, VerifyWebhook(stripe, body, stripeHeaders(liveHeader), "whsec_other", 1700000000), "no signature matches: the webhook was not signed with this secret, or was changed after signing")
	wantSignatureError(t, VerifyWebhook(stripe, body, stripeHeaders(strings.Replace(liveHeader, "t=1700000000", "t=1700000200", 1)), "whsec_live", 1700000200), "no signature matches: the webhook was not signed with this secret, or was changed after signing")
	wantSignatureError(t, VerifyWebhook(stripe, body, http.Header{}, "whsec_live", 1700000000), "missing stripe-signature header")
}

func TestVerifyWebhookAcceptsAnyOfSeveralSecrets(t *testing.T) {
	body := []byte(stripeBody)
	if err := VerifyWebhook(stripe, body, stripeHeaders(prevHeader), "whsec_live", 1700000000, "whsec_previous"); err != nil {
		t.Fatal(err)
	}
	if err := VerifyWebhook(stripe, body, stripeHeaders(prevHeader), "whsec_previous", 1700000000, "whsec_live"); err != nil {
		t.Fatal(err)
	}
	wantSignatureError(t, VerifyWebhook(stripe, body, stripeHeaders(prevHeader), "whsec_live", 1700000000, "whsec_older"), "no signature matches: the webhook was not signed with this secret, or was changed after signing")
	// A secret that is not valid base64 does not stop the others from being tried; alone it is reported.
	if err := VerifyWebhook(standard, []byte(`{"test": 2432232314}`), standardHeaders(), "whsec_not base64!", 1614265330, standardSecret); err != nil {
		t.Fatal(err)
	}
	wantSignatureError(t, VerifyWebhook(standard, []byte(`{"test": 2432232314}`), standardHeaders(), "whsec_not base64!", 1614265330), "the secret is not valid base64")
	wantSignatureError(t, VerifyWebhook(standard, []byte(`{"test": 2432232314}`), standardHeaders(), "whsec_not base64!", 1614265330, "whsec_AAAA"), "no signature matches: the webhook was not signed with this secret, or was changed after signing")
}

func TestVerifyWebhookSupportsHmacSha1AndSha512(t *testing.T) {
	body := []byte(`{"hello":"world"}`)
	cases := []struct{ algorithm, encoding, prefix, digest string }{
		{"sha1", "hex", "sha1=", "3774a10b725bed2347928357a452df18e162e32e"},
		{"sha512", "base64", "v1,", "qQHCJbyb8cXvoBKlfG0c23lIIf7Wg0xy1gJ+LImHLG5LlH5tXEjnNOmT+GbqL9IcHHofNGAFvB96CAlFdxdB+A=="},
		{"sha512", "hex", "", "a901c225bc9bf1c5efa012a57c6d1cdb794821fed6834c72d6027e2c89872c6e4b947e6d5c48e734e993f866ea2fd21c1c7a1f346005bc1f7a080945771741f8"},
		{"sha256", "hex", "", "d5d644dccc0b0763243db8acd3c44bab4adda9a2511ed24f2ba86379ff0f8a66"},
		{"", "hex", "", "d5d644dccc0b0763243db8acd3c44bab4adda9a2511ed24f2ba86379ff0f8a66"},
	}
	for _, c := range cases {
		signature := WebhookSignature{Algorithm: c.algorithm, Header: "x-signature", Encoding: c.encoding, Prefix: c.prefix, Signed: "{body}", Secret: "text"}
		headers := http.Header{}
		headers.Set("x-signature", c.prefix+c.digest)
		if err := VerifyWebhook(signature, body, headers, "s3cret", 0); err != nil {
			t.Fatalf("%s %s: %v", c.algorithm, c.encoding, err)
		}
		wantSignatureError(t, VerifyWebhook(signature, body, headers, "other", 0), "")
	}
	// The algorithm matters: a SHA-256 signature does not verify as SHA-1 or SHA-512.
	for _, algorithm := range []string{"sha1", "sha512"} {
		signature := WebhookSignature{Algorithm: algorithm, Header: "x-signature", Encoding: "hex", Prefix: "sha256=", Signed: "{body}", Secret: "text"}
		headers := http.Header{}
		headers.Set("x-signature", "sha256=d5d644dccc0b0763243db8acd3c44bab4adda9a2511ed24f2ba86379ff0f8a66")
		wantSignatureError(t, VerifyWebhook(signature, body, headers, "s3cret", 0), "")
	}
	wantSignatureError(t, VerifyWebhook(WebhookSignature{Algorithm: "md5", Header: "x-signature", Encoding: "hex", Signed: "{body}", Secret: "text"}, body, http.Header{}, "s3cret", 0), "unsupported signature algorithm md5")
}

func TestHashesMatchTheRfcVectors(t *testing.T) {
	// RFC 2202 test case 1 and RFC 4231 test case 1, through the same hash constructors the kit uses.
	key := []byte(strings.Repeat("\x0b", 20))
	for name, want := range map[string]string{"sha1": "b617318655057264e28bc0b6fb378c8ef146be00", "sha512": "87aa7cdea5ef619d4ff0b4241a1d6cb02379f4e2ce4ec2787ad0b30545e17cdedaa833b7d6b8a702038b274eaea3f4e4be9d914eeb61f1702e696c203a126854"} {
		newHash, _ := webhookHash(name)
		mac := hmac.New(newHash, key)
		mac.Write([]byte("Hi There"))
		if got := hex.EncodeToString(mac.Sum(nil)); got != want {
			t.Fatalf("%s: %s", name, got)
		}
	}
}
