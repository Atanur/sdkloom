// sdkloom Go kit: errors.
package sdkruntime

import "strconv"

// @block       errors.api_error
// @summary     The error for a non-2xx response; carries status, decoded body and request id (x-request-id, request-id or x-amzn-requestid, also in its message), and marks 429 and 5xx as retryable.
// @versions    >=1.18
// @source      [1] https://www.rfc-editor.org/rfc/rfc9110#section-15.5
// @quote       [1] "The 4xx (Client Error) class of status code indicates that the client seems to have erred."
// @source      [2] https://www.rfc-editor.org/rfc/rfc9110#section-15.6
// @quote       [2] "The 5xx (Server Error) class of status code indicates that the server is aware that it has erred or is incapable of performing the requested method."
// @retrieved   2026-12-05
// @tests       tests/client_test.go
// @requirement SDKL-ERR-001
// @requirement SDKL-ERR-002

const (
	tooManyRequests  = 429
	firstServerError = 500
)

// APIError is a non-2xx response. Generated SDKs wrap it in one type per declared error; use errors.As to tell them apart.
type APIError struct {
	// Name is the declared error's name, e.g. "PaymentNotFound", or "ApiError".
	Name      string
	Status    int
	Body      any
	Response  Response
	RequestID *string
}

// NewAPIError builds the error for a response.
func NewAPIError(name string, status int, body any, response Response) *APIError {
	return &APIError{Name: name, Status: status, Body: body, Response: response, RequestID: RequestIDOf(response)}
}

func (e *APIError) Error() string {
	text := e.Name + ": HTTP " + strconv.Itoa(e.Status)
	if e.RequestID != nil {
		text += " (request id " + *e.RequestID + ")"
	}
	return text
}

// Retryable is true for 429 and 5xx: sending the same request again may succeed.
func (e *APIError) Retryable() bool {
	return e.Status == tooManyRequests || e.Status >= firstServerError
}

// ErrorFactory builds the declared error for a status.
type ErrorFactory func(status int, body any, response Response) error

// @end

// @block       errors.transport_error
// @summary     The error for a request that got no HTTP response: a network failure or a timeout. A redirect is a response, not this error.
// @versions    >=1.18
// @source      [1] https://pkg.go.dev/net/http
// @quote       [1] "ErrUseLastResponse can be returned by Client.CheckRedirect hooks to control how redirects are processed."
// @retrieved   2026-12-05
// @tests       tests/transport_test.go
// @requirement SDKL-HTTP-004

// TransportError is a request that got no response; Reason is "timeout" or "network".
type TransportError struct {
	Reason string
	Cause  error
}

func (e *TransportError) Error() string {
	return "TransportError: request failed: " + e.Reason
}

func (e *TransportError) Unwrap() error {
	return e.Cause
}

// @end
