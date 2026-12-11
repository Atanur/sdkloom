// sdkloom Go kit: redirects and retries, which the client does around the transport.
package sdkruntime

import (
	"context"
	"crypto/rand"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"math"
	"net/http"
	"net/url"
	"strconv"
	"strings"
)

// @block       client.redirect
// @summary     Follows redirects itself, because the default transport never does: 301, 302, 303, 307 and 308 with a Location (resolved against the request URL, RFC 3986) up to MaxRedirects times per attempt (default 5, 0 is off), never from https to http, 303 (and 301 or 302 of anything but GET or HEAD) becoming a GET without a body or Content-Type, 307 and 308 keeping method and body, and Authorization, Cookie and Proxy-Authorization dropped for good once the origin changes. At the limit the last 3xx is the response.
// @versions    >=1.18
// @source      [1] https://www.rfc-editor.org/rfc/rfc9110#section-15.4.8
// @quote       [1] "the user agent MUST NOT change the request method if it performs an automatic redirection to that URI."
// @source      [2] https://www.rfc-editor.org/rfc/rfc9110#section-15.4.4
// @quote       [2] "A user agent can perform a retrieval request targeting that URI (a GET or HEAD request if using HTTP), which might also be redirected, and present the eventual result as an answer to the original request."
// @source      [3] https://pkg.go.dev/net/url
// @quote       [3] "ResolveReference resolves a URI reference to an absolute URI from an absolute base URI u, per RFC 3986 Section 5.2."
// @source      [4] https://pkg.go.dev/net/http
// @quote       [4] "These headers will be ignored when following a redirect to a domain that is not a subdomain match or exact match of the initial domain."
// @retrieved   2026-12-11
// @tests       tests/redirect_test.go
// @requirement SDKL-HTTP-014

// DefaultMaxRedirects is how many redirects one attempt follows when the client sets no limit.
const DefaultMaxRedirects = 5

func isRedirectStatus(status int) bool {
	switch status {
	case 301, 302, 303, 307, 308:
		return true
	}
	return false
}

// redirectOrigin is scheme, host and port, lower-cased, with the scheme's default port when there is none.
func redirectOrigin(address *url.URL) string {
	scheme := strings.ToLower(address.Scheme)
	port := address.Port()
	if port == "" {
		switch scheme {
		case "http":
			port = "80"
		case "https":
			port = "443"
		}
	}
	return scheme + "://" + strings.ToLower(address.Hostname()) + ":" + port
}

// redirectTarget is the request a redirect response asks for; ok is false when the response is not to be followed.
func redirectTarget(request Request, response Response) (Request, bool) {
	if !isRedirectStatus(response.Status) {
		return Request{}, false
	}
	location := response.Header("location")
	if location == nil || strings.TrimSpace(*location) == "" {
		return Request{}, false
	}
	base, err := url.Parse(request.URL)
	if err != nil {
		return Request{}, false
	}
	target, err := base.Parse(strings.TrimSpace(*location))
	if err != nil {
		return Request{}, false
	}
	scheme := strings.ToLower(target.Scheme)
	if (scheme != "http" && scheme != "https") || (strings.ToLower(base.Scheme) == "https" && scheme == "http") {
		return Request{}, false
	}
	next := request.WithURL(target.String())
	method := strings.ToUpper(request.Method)
	if response.Status == 303 || ((response.Status == 301 || response.Status == 302) && method != "GET" && method != "HEAD") {
		next.Method = "GET"
		next.Body = nil
		next.Headers = withoutHeader(withoutHeader(next.Headers, "content-type"), "content-length")
	}
	if redirectOrigin(base) != redirectOrigin(target) {
		for _, name := range []string{"authorization", "cookie", "proxy-authorization"} {
			next.Headers = withoutHeader(next.Headers, name)
		}
	}
	return next, true
}

// FollowRedirects sends request with send and follows its redirects, at most maxRedirects of them (a negative number
// is 0). A response that is not followed, also the last one at the limit, is returned as it is.
func FollowRedirects(maxRedirects int, send Next, request Request) (Response, error) {
	for followed := 0; ; followed++ {
		response, err := send(request)
		if err != nil || followed >= maxRedirects {
			return response, err
		}
		next, ok := redirectTarget(request, response)
		if !ok {
			return response, nil
		}
		request = next
	}
}

// @end

// @block       client.retry
// @summary     The retry loop around the transport, off unless a RetryPolicy says MaxRetries: repeats a 408, 429 or 5xx response or a "network" or "timeout" TransportError (never a cancellation) of a GET, HEAD, OPTIONS, PUT, DELETE or TRACE, of a request that carries the idempotency header, or of anything when RetryNonIdempotent is set; waits the exponential backoff (jittered by a factor in [0.5, 1.0) unless turned off) or Retry-After as seconds or an HTTP-date on the client's clock, capped at MaxDelayMs; AutoIdempotencyKey gives a POST or PATCH one UUID v4 for all attempts; a cancelled context ends the wait with a "cancelled" TransportError.
// @versions    >=1.18
// @source      [1] https://www.rfc-editor.org/rfc/rfc9110#section-10.2.3
// @quote       [1] "The Retry-After field value can be either an HTTP-date or a number of seconds to delay after receiving the response."
// @source      [2] https://www.rfc-editor.org/rfc/rfc9110#section-9.2.2
// @quote       [2] "Of the request methods defined by this specification, PUT, DELETE, and safe request methods are idempotent."
// @source      [3] https://pkg.go.dev/net/http
// @quote       [3] "ParseTime parses a time header (such as the Date: header), trying each of the three formats allowed by HTTP/1.1: TimeFormat, time.RFC850, and time.ANSIC."
// @source      [4] https://pkg.go.dev/crypto/rand
// @quote       [4] "Package rand implements a cryptographically secure random number generator."
// @retrieved   2026-12-11
// @tests       tests/retry_test.go
// @requirement SDKL-RETRY-001
// @requirement SDKL-RETRY-002
// @requirement SDKL-RETRY-003
// @requirement SDKL-ERR-004
// @requirement SDKL-CALL-001
// @requirement SDKL-LIFE-002

// The defaults of a RetryPolicy.
const (
	DefaultInitialDelayMs    = 500
	DefaultMaxDelayMs        = 30000
	DefaultIdempotencyHeader = "Idempotency-Key"
)

// RetryPolicy says how a client repeats a call whose outcome is retryable. The zero value retries nothing: set
// MaxRetries to turn retries on. Optional values are Opt, as everywhere in the kit, so that 0 and "not set" differ:
// an unset InitialDelayMs is DefaultInitialDelayMs, an unset MaxDelayMs DefaultMaxDelayMs and an unset Jitter is on
// (Jitter: Some(false) turns it off). A per-call policy (WithRetry) replaces the client's whole policy.
type RetryPolicy struct {
	// MaxRetries is how many times a call is repeated after its first attempt; 0 (or less) is off.
	MaxRetries int
	// InitialDelayMs is the wait before the first retry; it doubles for each further one.
	InitialDelayMs Opt[int64]
	// MaxDelayMs is the longest wait, also the cap for Retry-After.
	MaxDelayMs Opt[int64]
	// Jitter multiplies each backoff wait by a random factor in [0.5, 1.0); on when unset.
	Jitter Opt[bool]
	// RetryNonIdempotent repeats a POST or PATCH even without an idempotency key.
	RetryNonIdempotent bool
	// IdempotencyHeader names the header an idempotency key is sent in; DefaultIdempotencyHeader when empty.
	IdempotencyHeader string
	// AutoIdempotencyKey gives a POST or PATCH without that header a random UUID v4 key, the same for every attempt.
	AutoIdempotencyKey bool
}

type retryPlan struct {
	maxRetries    int
	initialMs     int64
	maxMs         int64
	jitter        bool
	nonIdempotent bool
	header        string
	auto          bool
}

func (p RetryPolicy) plan() retryPlan {
	plan := retryPlan{
		maxRetries:    p.MaxRetries,
		initialMs:     p.InitialDelayMs.Or(DefaultInitialDelayMs),
		maxMs:         p.MaxDelayMs.Or(DefaultMaxDelayMs),
		jitter:        p.Jitter.Or(true),
		nonIdempotent: p.RetryNonIdempotent,
		header:        p.IdempotencyHeader,
		auto:          p.AutoIdempotencyKey,
	}
	if plan.header == "" {
		plan.header = DefaultIdempotencyHeader
	}
	if plan.initialMs < 0 {
		plan.initialMs = 0
	}
	if plan.maxMs < 0 {
		plan.maxMs = 0
	}
	return plan
}

// randomUnit is a random number in [0, 1); tests replace it.
var randomUnit = func() float64 {
	var bytes [8]byte
	if _, err := rand.Read(bytes[:]); err != nil {
		panic("sdkruntime: no random source: " + err.Error())
	}
	return float64(binary.BigEndian.Uint64(bytes[:])>>11) / float64(uint64(1)<<53)
}

// newUUID is a random (version 4) UUID.
func newUUID() string {
	var bytes [16]byte
	if _, err := rand.Read(bytes[:]); err != nil {
		panic("sdkruntime: no random source: " + err.Error())
	}
	bytes[6] = bytes[6]&0x0f | 0x40
	bytes[8] = bytes[8]&0x3f | 0x80
	text := hex.EncodeToString(bytes[:])
	return text[0:8] + "-" + text[8:12] + "-" + text[12:16] + "-" + text[16:20] + "-" + text[20:]
}

func (p retryPlan) idempotentMethod(method string) bool {
	switch strings.ToUpper(method) {
	case "GET", "HEAD", "OPTIONS", "PUT", "DELETE", "TRACE":
		return true
	}
	return false
}

func (p retryPlan) mayRepeat(request Request) bool {
	return p.nonIdempotent || p.idempotentMethod(request.Method) || request.Header(p.header) != nil
}

// withAutoKey gives a POST or PATCH without the idempotency header its key.
func (p retryPlan) withAutoKey(request Request) Request {
	method := strings.ToUpper(request.Method)
	if p.auto && (method == "POST" || method == "PATCH") && request.Header(p.header) == nil {
		return request.WithHeader(p.header, newUUID())
	}
	return request
}

func isDigits(text string) bool {
	for _, char := range text {
		if char < '0' || char > '9' {
			return false
		}
	}
	return text != ""
}

// retryAfterMs is the wait a Retry-After header asks for, in milliseconds (negative when the date has passed); ok is
// false without the header or when it cannot be read.
func retryAfterMs(response Response, clock Clock) (ms int64, ok bool) {
	header := response.Header("retry-after")
	if header == nil {
		return 0, false
	}
	text := strings.TrimSpace(*header)
	if isDigits(text) {
		seconds, err := strconv.ParseInt(text, 10, 64)
		if err != nil || seconds > math.MaxInt64/1000 {
			return math.MaxInt64, true
		}
		return seconds * 1000, true
	}
	when, err := http.ParseTime(text)
	if err != nil {
		return 0, false
	}
	return when.Unix()*1000 + int64(when.Nanosecond())/1000000 - clock.Now(), true
}

// backoffMs is min(MaxDelayMs, InitialDelayMs * 2^(n-1)), times the jitter factor when it is on.
func (p retryPlan) backoffMs(n int) int64 {
	delay := p.initialMs
	for step := 1; step < n && delay < p.maxMs; step++ {
		delay *= 2
	}
	if delay > p.maxMs {
		delay = p.maxMs
	}
	if p.jitter {
		delay = int64(float64(delay) * (0.5 + 0.5*randomUnit()))
	}
	return delay
}

// delayMs is the wait before attempt n+1: Retry-After (without jitter, 0 to MaxDelayMs) or the backoff.
func (p retryPlan) delayMs(n int, response Response, hasResponse bool, clock Clock) int64 {
	if hasResponse {
		if ms, ok := retryAfterMs(response, clock); ok {
			if ms < 0 {
				return 0
			}
			if ms > p.maxMs {
				return p.maxMs
			}
			return ms
		}
	}
	return p.backoffMs(n)
}

// again reports whether the outcome of attempt n is to be followed by another attempt, and after how long.
func (p retryPlan) again(n int, request Request, response Response, err error, clock Clock) (int64, bool) {
	retryable := false
	if err != nil {
		var transport *TransportError
		retryable = errors.As(err, &transport) && transport.Retryable()
	} else {
		retryable = retryableStatus(response.Status)
	}
	if !retryable || n > p.maxRetries || !p.mayRepeat(request) {
		return 0, false
	}
	return p.delayMs(n, response, err == nil, clock), true
}

// cancellation is the TransportError of a call whose context ended: "cancelled", or "timeout" for a deadline.
func cancellation(err error) *TransportError {
	reason := ReasonCancelled
	if errors.Is(err, context.DeadlineExceeded) {
		reason = ReasonTimeout
	}
	return &TransportError{Reason: reason, Cause: err}
}

// sendWithRetries sends request with attempt, repeating it as the plan says; the waits use clock and end with ctx.
func sendWithRetries(ctx context.Context, clock Clock, plan retryPlan, request Request, attempt Next) (Response, error) {
	request = plan.withAutoKey(request)
	for n := 1; ; n++ {
		response, err := attempt(request)
		delay, repeat := plan.again(n, request, response, err, clock)
		if !repeat {
			return response, err
		}
		if waitErr := SleepOn(ctx, clock, delay); waitErr != nil {
			return Response{}, cancellation(waitErr)
		}
	}
}

// @end
