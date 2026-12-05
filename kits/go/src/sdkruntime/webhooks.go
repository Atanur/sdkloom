// sdkloom Go kit: verifying the signature of a webhook the API sent.
package sdkruntime

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"net/http"
	"regexp"
	"strconv"
	"strings"
)

// @block       webhooks.verify
// @summary     Verifies a webhook's HMAC-SHA256 signature as the definition describes it (signed text from the body and headers, several signatures in one header, an optional timestamp tolerance against replays), comparing in constant time, and returns *WebhookSignatureError.
// @versions    >=1.18
// @source      [1] https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md
// @quote       [1] "When verifying symmetric signatures, use a constant time comparison function to compare the calculated with the expected signature."
// @quote       [1] "The signature header is a space delimited list of signatures associated with this webhook."
// @source      [2] https://pkg.go.dev/crypto/hmac
// @quote       [2] "Equal compares two MACs for equality without leaking timing information."
// @retrieved   2026-12-05
// @tests       tests/webhooks_test.go
// @requirement SDKL-HOOK-001

// WebhookSignature says how a webhook is signed; the same fields as the definition's hmacSignature().
type WebhookSignature struct {
	Header           string
	Encoding         string // "hex" or "base64"
	Prefix           string
	Separator        string // "" when the header holds one signature
	Signed           string // e.g. "{webhook-id}.{webhook-timestamp}.{body}"
	TimestampHeader  string // "" when the webhook carries no timestamp
	ToleranceSeconds int64
	Secret           string // "text" or "base64"
	SecretPrefix     string
}

// WebhookSignatureError means the webhook was not signed with the secret, or is too old or too new.
type WebhookSignatureError struct {
	Message string
}

func (e *WebhookSignatureError) Error() string {
	return e.Message
}

var (
	webhookPlaceholder = regexp.MustCompile(`\{([^{}]*)\}`)
	webhookTimestamp   = regexp.MustCompile(`^[0-9]{1,15}$`)
)

func signatureError(format string, args ...any) error {
	return &WebhookSignatureError{Message: fmt.Sprintf(format, args...)}
}

// VerifyWebhook returns nil when one of the header's signatures is the HMAC of the signed text, made in time.
func VerifyWebhook(signature WebhookSignature, body []byte, headers http.Header, secret string, nowSeconds int64) error {
	if signature.TimestampHeader != "" {
		stamp := strings.TrimSpace(headers.Get(signature.TimestampHeader))
		if !webhookTimestamp.MatchString(stamp) {
			return signatureError("missing or invalid %s header", signature.TimestampHeader)
		}
		signed, _ := strconv.ParseInt(stamp, 10, 64)
		age := nowSeconds - signed
		if age > signature.ToleranceSeconds || -age > signature.ToleranceSeconds {
			return signatureError("the webhook was signed at %s, more than %d s from now", stamp, signature.ToleranceSeconds)
		}
	}
	given, present := headers[http.CanonicalHeaderKey(signature.Header)]
	if !present || len(given) == 0 {
		return signatureError("missing %s header", signature.Header)
	}
	var message []byte
	last := 0
	for _, match := range webhookPlaceholder.FindAllStringSubmatchIndex(signature.Signed, -1) {
		message = append(message, signature.Signed[last:match[0]]...)
		name := signature.Signed[match[2]:match[3]]
		if name == "body" {
			message = append(message, body...)
		} else {
			values, found := headers[http.CanonicalHeaderKey(name)]
			if !found || len(values) == 0 {
				return signatureError("missing %s header", name)
			}
			message = append(message, values[0]...)
		}
		last = match[1]
	}
	message = append(message, signature.Signed[last:]...)
	keyText := secret
	if signature.SecretPrefix != "" {
		keyText = strings.TrimPrefix(secret, signature.SecretPrefix)
	}
	key := []byte(keyText)
	if signature.Secret == "base64" {
		decoded, err := base64.StdEncoding.DecodeString(keyText)
		if err != nil {
			return signatureError("the secret is not valid base64")
		}
		key = decoded
	}
	mac := hmac.New(sha256.New, key)
	mac.Write(message)
	digest := mac.Sum(nil)
	expected := base64.StdEncoding.EncodeToString(digest)
	if signature.Encoding == "hex" {
		expected = hex.EncodeToString(digest)
	}
	candidates := []string{given[0]}
	if signature.Separator != "" {
		candidates = strings.Split(given[0], signature.Separator)
	}
	matched := false
	for _, candidate := range candidates {
		if strings.HasPrefix(candidate, signature.Prefix) {
			// hmac.Equal compares in constant time.
			matched = hmac.Equal([]byte(candidate[len(signature.Prefix):]), []byte(expected)) || matched
		}
	}
	if !matched {
		return signatureError("no signature matches: the webhook was not signed with this secret, or was changed after signing")
	}
	return nil
}

// @end
