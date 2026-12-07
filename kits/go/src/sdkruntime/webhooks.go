// sdkloom Go kit: verifying the signature of a webhook the API sent.
package sdkruntime

import (
	"crypto/hmac"
	"crypto/sha1"
	"crypto/sha256"
	"crypto/sha512"
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"hash"
	"net/http"
	"regexp"
	"strconv"
	"strings"
)

// @block       webhooks.verify
// @summary     Verifies a webhook's HMAC signature (SHA-1, SHA-256 or SHA-512) as the definition describes it (signed text from the body, headers and composite-header parameters; several signatures in one header, or a composite header like Stripe's t=...,v1=...; an optional timestamp tolerance against replays; the current secret and any previous ones for rotation), comparing in constant time, and returns *WebhookSignatureError.
// @versions    >=1.18
// @source      [1] https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md
// @quote       [1] "When verifying symmetric signatures, use a constant time comparison function to compare the calculated with the expected signature."
// @quote       [1] "The signature header is a space delimited list of signatures associated with this webhook."
// @source      [2] https://pkg.go.dev/crypto/hmac
// @quote       [2] "Equal compares two MACs for equality without leaking timing information."
// @source      [3] https://docs.stripe.com/webhooks
// @quote       [3] "To mitigate such attacks, Stripe includes a timestamp in the Stripe-Signature header."
// @retrieved   2026-12-05
// @tests       tests/webhooks_test.go
// @requirement SDKL-HOOK-001

// WebhookSignature says how a webhook is signed; the same fields as the definition's hmacSignature().
type WebhookSignature struct {
	Algorithm          string // "sha1", "sha256" or "sha512"; "" is "sha256"
	Header             string
	Encoding           string // "hex" or "base64"
	Prefix             string
	Separator          string // "" when the header holds one signature
	CompositeSeparator string // "" unless the header is composite: key=value parameters like Stripe's t=...,v1=...
	SignatureKey       string // the composite parameter that holds a signature
	Signed             string // e.g. "{webhook-id}.{webhook-timestamp}.{body}", or "{@t}.{body}" with a composite header
	TimestampHeader    string // "" when the webhook carries no timestamp in a header
	TimestampKey       string // the composite parameter that holds the timestamp, "" when there is none
	ToleranceSeconds   int64
	Secret             string // "text" or "base64"
	SecretPrefix       string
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

type webhookParameter struct {
	key   string
	value string
}

// webhookParameters reads the key=value parameters of a composite header, in order; items without "=" are ignored.
func webhookParameters(given string, separator string) []webhookParameter {
	var parameters []webhookParameter
	for _, item := range strings.Split(given, separator) {
		at := strings.Index(item, "=")
		if at >= 0 {
			parameters = append(parameters, webhookParameter{strings.TrimSpace(item[:at]), strings.TrimSpace(item[at+1:])})
		}
	}
	return parameters
}

func webhookParameterValue(parameters []webhookParameter, key string) (string, bool) {
	for _, parameter := range parameters {
		if parameter.key == key {
			return parameter.value, true
		}
	}
	return "", false
}

func checkWebhookTimestamp(stamp string, label string, tolerance int64, nowSeconds int64) error {
	stamp = strings.TrimSpace(stamp)
	if !webhookTimestamp.MatchString(stamp) {
		return signatureError("missing or invalid %s", label)
	}
	signed, _ := strconv.ParseInt(stamp, 10, 64)
	age := nowSeconds - signed
	if age > tolerance || -age > tolerance {
		return signatureError("the webhook was signed at %s, more than %d s from now", stamp, tolerance)
	}
	return nil
}

func webhookHash(algorithm string) (func() hash.Hash, bool) {
	switch algorithm {
	case "", "sha256":
		return sha256.New, true
	case "sha1":
		return sha1.New, true
	case "sha512":
		return sha512.New, true
	}
	return nil, false
}

// VerifyWebhook returns nil when one of the header's signatures is the HMAC of the signed text for the secret or one of
// the previous secrets (pass them while the sender rotates its secret), made in time.
func VerifyWebhook(signature WebhookSignature, body []byte, headers http.Header, secret string, nowSeconds int64, previous ...string) error {
	secrets := append([]string{secret}, previous...)
	newHash, known := webhookHash(signature.Algorithm)
	if !known {
		return signatureError("unsupported signature algorithm %s", signature.Algorithm)
	}
	if signature.TimestampHeader != "" {
		if err := checkWebhookTimestamp(headers.Get(signature.TimestampHeader), signature.TimestampHeader+" header", signature.ToleranceSeconds, nowSeconds); err != nil {
			return err
		}
	}
	given, present := headers[http.CanonicalHeaderKey(signature.Header)]
	if !present || len(given) == 0 {
		return signatureError("missing %s header", signature.Header)
	}
	var parameters []webhookParameter
	if signature.CompositeSeparator != "" {
		parameters = webhookParameters(given[0], signature.CompositeSeparator)
	}
	if signature.TimestampKey != "" {
		stamp, _ := webhookParameterValue(parameters, signature.TimestampKey)
		if err := checkWebhookTimestamp(stamp, signature.TimestampKey+" in the "+signature.Header+" header", signature.ToleranceSeconds, nowSeconds); err != nil {
			return err
		}
	}
	var message []byte
	last := 0
	for _, match := range webhookPlaceholder.FindAllStringSubmatchIndex(signature.Signed, -1) {
		message = append(message, signature.Signed[last:match[0]]...)
		name := signature.Signed[match[2]:match[3]]
		if name == "body" {
			message = append(message, body...)
		} else if strings.HasPrefix(name, "@") {
			value, found := webhookParameterValue(parameters, name[1:])
			if !found {
				return signatureError("missing %s in the %s header", name[1:], signature.Header)
			}
			message = append(message, value...)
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
	var candidates []string
	if signature.CompositeSeparator != "" {
		for _, parameter := range parameters {
			if parameter.key == signature.SignatureKey {
				candidates = append(candidates, parameter.value)
			}
		}
	} else {
		pieces := []string{given[0]}
		if signature.Separator != "" {
			pieces = strings.Split(given[0], signature.Separator)
		}
		for _, piece := range pieces {
			if strings.HasPrefix(piece, signature.Prefix) {
				candidates = append(candidates, piece[len(signature.Prefix):])
			}
		}
	}
	matched := false
	unusable := 0
	for _, text := range secrets {
		keyText := text
		if signature.SecretPrefix != "" {
			keyText = strings.TrimPrefix(text, signature.SecretPrefix)
		}
		key := []byte(keyText)
		if signature.Secret == "base64" {
			decoded, err := base64.StdEncoding.DecodeString(keyText)
			if err != nil {
				unusable++
				continue
			}
			key = decoded
		}
		mac := hmac.New(newHash, key)
		mac.Write(message)
		digest := mac.Sum(nil)
		expected := base64.StdEncoding.EncodeToString(digest)
		if signature.Encoding == "hex" {
			expected = hex.EncodeToString(digest)
		}
		for _, candidate := range candidates {
			// hmac.Equal compares in constant time; every candidate is compared with every secret.
			matched = hmac.Equal([]byte(candidate), []byte(expected)) || matched
		}
	}
	if matched {
		return nil
	}
	if unusable == len(secrets) {
		return signatureError("the secret is not valid base64")
	}
	return signatureError("no signature matches: the webhook was not signed with this secret, or was changed after signing")
}

// @end
