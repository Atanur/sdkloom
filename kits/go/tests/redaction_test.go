// @requirement SDKL-HTTP-001
// @requirement SDKL-HTTP-003
// @requirement SDKL-ERR-001
package sdkruntime

import (
	"fmt"
	"strings"
	"testing"
)

const sentinel = "sk_live_SENTINEL_9f2c"

var credentialHeaders = []Header{
	{Name: "Authorization", Value: "Bearer " + sentinel},
	{Name: "COOKIE", Value: "sid=" + sentinel},
	{Name: "Set-Cookie", Value: "sid=" + sentinel},
	{Name: "Proxy-Authorization", Value: "Basic " + sentinel},
	{Name: "X-API-KEY", Value: sentinel},
	{Name: "Accept", Value: "application/json"},
}

var verbs = []string{"%v", "%+v", "%#v", "%s"}

func assertHidden(t *testing.T, what string, value any) {
	t.Helper()
	for _, verb := range verbs {
		text := fmt.Sprintf(verb, value)
		if strings.Contains(text, sentinel) {
			t.Errorf("%s with %s leaks the secret: %s", what, verb, text)
		}
		if !strings.Contains(text, Redacted) {
			t.Errorf("%s with %s does not show %s: %s", what, verb, Redacted, text)
		}
	}
}

func TestEveryCredentialHeaderIsRedactedWhateverItsCase(t *testing.T) {
	for _, header := range credentialHeaders[:5] {
		if !IsSensitiveHeader(header.Name) || !strings.Contains(header.String(), Redacted) || strings.Contains(header.String(), sentinel) {
			t.Errorf("%s is not redacted: %s", header.Name, header)
		}
	}
	if IsSensitiveHeader("Accept") || credentialHeaders[5].String() != "Accept: application/json" {
		t.Error("a plain header must show as it is")
	}
}

func TestARequestAndAResponseNeverShowCredentials(t *testing.T) {
	request := Request{Method: "GET", URL: "https://a.test/x", Headers: credentialHeaders, Body: []byte(sentinel)}
	response := Response{Status: 401, Headers: credentialHeaders, Body: []byte(sentinel)}

	assertHidden(t, "request", request)
	assertHidden(t, "response", response)
	assertHidden(t, "headers", credentialHeaders)
	if !strings.Contains(request.String(), "application/json") || !strings.Contains(request.String(), "21 bytes") {
		t.Errorf("a request keeps its plain headers and says how big its body is: %s", request)
	}
	if got := request.Header("authorization"); got == nil || *got != "Bearer "+sentinel {
		t.Error("redaction must not change what is sent")
	}
}

func TestAnErrorNeverShowsTheCredentialsOfItsResponse(t *testing.T) {
	failure := NewAPIError("ApiError", 401, nil, Response{Status: 401, Headers: credentialHeaders})
	for _, verb := range verbs {
		if strings.Contains(fmt.Sprintf(verb, failure), sentinel) || strings.Contains(fmt.Sprintf(verb, *failure), sentinel) {
			t.Errorf("the error leaks with %s", verb)
		}
	}
	if !strings.Contains(fmt.Sprintf("%#v", *failure), Redacted) {
		t.Error("the response inside the error is not redacted")
	}
}

func TestAMiddlewareContextHidesItsConfiguration(t *testing.T) {
	ctx := NewContext(nil, map[string]any{"apiKey": sentinel}, OperationInfo{Name: "getVault"}, nil, nil, SdkInfo{}, nil, nil)
	assertHidden(t, "context", ctx)
}

func TestFormatModelRedactsSecretsAndKeepsTheRest(t *testing.T) {
	text := FormatModel("Vault", ShownField("Label", "main"), SecretField("Token"), OptSecretField("Extra", true), OptSecretField("Other", false))

	if text != "Vault{Label:main Token:[REDACTED] Extra:[REDACTED] Other:unset}" {
		t.Errorf("got %s", text)
	}
}
