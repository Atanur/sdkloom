// sdkloom Go kit: calling one operation.
package sdkruntime

import (
	"context"
	"io"
	"strconv"
	"strings"
)

// @block       client.call
// @summary     Sends one operation: refuses one newer than the pinned API version, builds URL, headers (with the API version) and body, runs the middleware chain, sends it and turns a non-2xx response into the declared error. A stream body is passed on unread and a stream result is asked for as a stream, so neither is collected in memory.
// @versions    >=1.18
// @source      [1] https://www.rfc-editor.org/rfc/rfc9110#section-15.5
// @quote       [1] "The 4xx (Client Error) class of status code indicates that the client seems to have erred."
// @source      [2] https://www.rfc-editor.org/rfc/rfc9110#section-15.6
// @quote       [2] "The 5xx (Server Error) class of status code indicates that the server is aware that it has erred or is incapable of performing the requested method."
// @retrieved   2026-12-05
// @tests       tests/client_test.go
// @tests       tests/stream_test.go
// @tests       tests/retry_test.go
// @tests       tests/redirect_test.go
// @requirement SDKL-ERR-001
// @requirement SDKL-PIPE-001
// @requirement SDKL-OBS-001
// @requirement SDKL-HTTP-016
// @requirement SDKL-CALL-001
// @requirement SDKL-LIFE-001

// Next sends a request on to the rest of the chain.
type Next func(request Request) (Response, error)

// Middleware wraps every call: change the request, call next zero or more times, change the response.
type Middleware func(request Request, next Next, ctx Context) (Response, error)

// MiddlewareEntry is a middleware with its configuration bound.
type MiddlewareEntry struct {
	Name string
	Run  Middleware
}

// Credential gives a secret as text when a call needs it, e.g. a token that is refreshed or read from a vault. It is
// called before every request the middleware it configures handles.
type Credential func(ctx context.Context) (string, error)

// StaticCredential is a Credential that always gives text.
func StaticCredential(text string) Credential {
	return func(context.Context) (string, error) { return text, nil }
}

// CredentialError is a Credential that failed; it names the middleware and the field, never the value.
type CredentialError struct {
	Middleware string
	Field      string
	Err        error
}

func (e *CredentialError) Error() string {
	return "credential " + e.Field + " of middleware " + e.Middleware + " failed: " + e.Err.Error()
}

func (e *CredentialError) Unwrap() error { return e.Err }

// resolveCredentials gives the config with every Credential replaced by its text; a nil Credential is empty text.
func resolveCredentials(goContext context.Context, name string, config map[string]any) (map[string]any, error) {
	var resolved map[string]any
	for field, value := range config {
		credential, ok := value.(Credential)
		if !ok {
			continue
		}
		text := ""
		if credential != nil {
			var err error
			if text, err = credential(goContext); err != nil {
				return nil, &CredentialError{Middleware: name, Field: field, Err: err}
			}
		}
		if resolved == nil {
			resolved = make(map[string]any, len(config))
			for key, original := range config {
				resolved[key] = original
			}
		}
		resolved[field] = text
	}
	if resolved == nil {
		return config, nil
	}
	return resolved, nil
}

// Entry binds a middleware to its configuration. A config value that is a Credential is called before every request
// and the middleware gets its text.
func Entry(name string, middleware Middleware, config map[string]any) MiddlewareEntry {
	return MiddlewareEntry{Name: name, Run: func(request Request, next Next, ctx Context) (Response, error) {
		resolved, err := resolveCredentials(ctx.Go, name, config)
		if err != nil {
			return Response{}, err
		}
		return middleware(request, next, ctx.WithConfig(resolved))
	}}
}

// Body kinds and result kinds of an operation.
const (
	KindJSON   = "json"
	KindBytes  = "bytes"
	KindStream = "stream"
	// KindEvents is a result of server-sent events, read with NewEventStream.
	KindEvents = "events"
	// KindMultipart is a multipart/form-data body (a MultipartForm).
	KindMultipart = "multipart"
	// KindForm is an application/x-www-form-urlencoded body (a model, see EncodeForm); only a request body.
	KindForm = "form"
	// KindText is a result read as text (text/plain, text/csv, application/xml); only a result.
	KindText = "text"
)

// OperationSpec is what generated code knows about one operation.
type OperationSpec struct {
	Name   string
	Method string
	Path   string
	// Body is "", KindJSON, KindForm, KindBytes, KindStream or KindMultipart; Result may also be KindText or KindEvents.
	Body   string
	Result string
	Errors map[int]ErrorFactory
	Use    []string
	// Skip names SDK-wide middleware this operation does not run.
	Skip []string
	// Since is the first API version that has the operation; "" for every version.
	Since string
	// ContentType replaces the default Content-Type of a JSON, bytes or stream body (application/merge-patch+json).
	ContentType string
	// Accept replaces the default Accept header of the result kind.
	Accept string
	// Parts are the named parts of a typed multipart body; without them any parts are accepted.
	Parts []PartSpec
}

// Args are one call's parameters; a nil query or header value is left out.
type Args struct {
	Path    map[string]any
	Query   []QueryParam
	Headers []QueryParam
	// Body is a model, plain JSON data, []byte or an io.Reader, by the operation's body kind.
	Body any
}

// CallOptions change one call.
type CallOptions struct {
	TimeoutMs Opt[int64]
	Headers   []Header
	// Retry replaces the client's retry policy for this call; nil keeps the client's.
	Retry *RetryPolicy
	// IdempotencyKey is sent in the policy's idempotency header on every attempt.
	IdempotencyKey string
	BaseURL        string
	// URL is called instead of the URL the path and query make (the next page a Link header named); see ResolveURL.
	URL string
}

// CallOption changes one call, e.g. WithTimeout(5000).
type CallOption func(*CallOptions)

// WithTimeout limits one call to ms milliseconds.
func WithTimeout(ms int64) CallOption {
	return func(options *CallOptions) { options.TimeoutMs = Some(ms) }
}

// WithRetry replaces the client's retry policy for one call.
func WithRetry(policy RetryPolicy) CallOption {
	return func(options *CallOptions) { options.Retry = &policy }
}

// WithIdempotencyKey sends key in the retry policy's idempotency header (Idempotency-Key by default) on every attempt,
// which also lets a POST or PATCH be retried.
func WithIdempotencyKey(key string) CallOption {
	return func(options *CallOptions) { options.IdempotencyKey = key }
}

// WithHeader adds a header to one call.
func WithHeader(name, value string) CallOption {
	return func(options *CallOptions) { options.Headers = append(options.Headers, Header{Name: name, Value: value}) }
}

// WithBaseURL sends one call to another server.
func WithBaseURL(url string) CallOption {
	return func(options *CallOptions) { options.BaseURL = url }
}

// WithURL calls url instead of the URL the operation's path and query make, e.g. the next page a Link header named.
func WithURL(url string) CallOption {
	return func(options *CallOptions) { options.URL = url }
}

// Runtime is everything a client shares between calls. Safe for concurrent use.
type Runtime struct {
	BaseURL        string
	Transport      Transport
	Clock          Clock
	State          *State
	Middleware     []MiddlewareEntry
	Registry       map[string]MiddlewareEntry
	UserMiddleware []MiddlewareEntry
	Listeners      []EventListener
	TimeoutMs      Opt[int64]
	// Retry is the client's retry policy; the zero value retries nothing.
	Retry RetryPolicy
	// MaxRedirects is how many redirects one attempt follows; DefaultMaxRedirects when unset, 0 turns following off.
	MaxRedirects Opt[int]
	// AllowedPaginationOrigins lists extra origins (scheme://host[:port]) a Link pagination URL may leave BaseURL for.
	AllowedPaginationOrigins []string
	SDK            SdkInfo
	// APIVersion is the API version the client is pinned to, or nil when the API has none.
	APIVersion *APIVersion
	// Tracer starts a span per call and sends its traceparent; nil for none.
	Tracer Tracer
}

// APIVersion is the version a client is pinned to (Value), the header that carries it and every version, oldest first.
type APIVersion struct {
	Header string
	Value  string
	Values []string
}

func indexOf(values []string, value string) int {
	for i, candidate := range values {
		if candidate == value {
			return i
		}
	}
	return -1
}

// Check refuses an operation newer than the pinned version, or a version the SDK does not know.
func (v *APIVersion) Check(operation, since string) error {
	if v == nil {
		return nil
	}
	pinned := indexOf(v.Values, v.Value)
	if pinned < 0 {
		return &ArgumentError{Message: "unknown API version " + v.Value + "; this SDK knows " + strings.Join(v.Values, ", ")}
	}
	if since != "" && indexOf(v.Values, since) > pinned {
		return &ArgumentError{Message: operation + " needs API version " + since + " or later; this client uses " + v.Value}
	}
	return nil
}

func orDefault(value, fallback string) string {
	if value != "" {
		return value
	}
	return fallback
}

// encodeBody returns the body in memory, or for a stream body the reader it is sent from as it is read.
func encodeBody(spec OperationSpec, value any) ([]byte, io.Reader, string, error) {
	if spec.Body == "" || value == nil {
		return nil, nil, "", nil
	}
	if reader, ok := value.(io.Reader); ok && spec.Body == KindStream {
		return nil, OnceReader(reader), orDefault(spec.ContentType, "application/octet-stream"), nil
	}
	data, contentType, err := encodeBytes(spec, value)
	return data, nil, contentType, err
}

func encodeBytes(spec OperationSpec, value any) ([]byte, string, error) {
	switch spec.Body {
	case KindJSON:
		encoded, err := EncodeJSON(value)
		return encoded, orDefault(spec.ContentType, "application/json"), err
	case KindForm:
		return EncodeForm(value)
	case KindBytes:
		data, _ := value.([]byte)
		return data, orDefault(spec.ContentType, "application/octet-stream"), nil
	case KindMultipart:
		form, _ := value.(MultipartForm)
		if spec.Parts != nil {
			checked, err := CheckParts(form, spec.Parts)
			if err != nil {
				return nil, "", err
			}
			form = checked
		}
		boundary := MultipartBoundary()
		return form.Encode(boundary), "multipart/form-data; boundary=" + boundary, nil
	default:
		data, _ := value.([]byte)
		return data, orDefault(spec.ContentType, "application/octet-stream"), nil
	}
}

// NoContent reports a response with nothing to read: a 204 or 205, or an empty body. A result that is optional is
// absent then; a required one is a decode error and a text result is the empty string.
func NoContent(response Response) bool {
	return response.Status == 204 || response.Status == 205 || (response.Stream == nil && len(response.Body) == 0)
}

// NoBodyError is the DecodeError of a required JSON result whose response has no body.
func NoBodyError(response Response) error {
	return &DecodeError{Path: "$", Message: "expected a JSON body, got none (status " + strconv.Itoa(response.Status) + ")"}
}

func buildRequest(runtime *Runtime, spec OperationSpec, args Args, options CallOptions) (Request, error) {
	base := runtime.BaseURL
	if options.BaseURL != "" {
		base = options.BaseURL
	}
	url := ResolveURL(base, options.URL)
	if options.URL == "" {
		built, err := BuildURL(base, spec.Path, args.Path, args.Query)
		if err != nil {
			return Request{}, err
		}
		url = built
	}
	body, stream, contentType, err := encodeBody(spec, args.Body)
	if err != nil {
		return Request{}, err
	}
	accept := "application/json"
	if spec.Result == KindEvents {
		accept = "text/event-stream"
	} else if spec.Result == KindBytes || spec.Result == KindStream {
		accept = "*/*"
	}
	accept = orDefault(spec.Accept, accept)
	request := NewRequest(spec.Method, url).WithHeader("accept", accept)
	if runtime.APIVersion != nil {
		request = request.WithHeader(runtime.APIVersion.Header, runtime.APIVersion.Value)
	}
	if contentType != "" {
		request = request.WithHeader("content-type", contentType)
	}
	for _, header := range args.Headers {
		if header.Value != nil {
			request = request.WithHeader(header.Name, Scalar(header.Value))
		}
	}
	for _, header := range options.Headers {
		request = request.WithHeader(header.Name, header.Value)
	}
	if body != nil {
		request.Body = body
	}
	request.Stream = stream
	return request, nil
}

func errorFor(spec OperationSpec, response Response) error {
	body, err := response.JSON()
	if err != nil {
		body = response.Text()
	}
	if factory, ok := spec.Errors[response.Status]; ok {
		return factory(response.Status, body, response)
	}
	return NewAPIError("ApiError", response.Status, body, response)
}

func runPipeline(handlers []func(Request, Next) (Response, error), request Request, last Next) (Response, error) {
	var step func(index int) Next
	step = func(index int) Next {
		return func(current Request) (Response, error) {
			if index >= len(handlers) {
				return last(current)
			}
			return handlers[index](current, step(index+1))
		}
	}
	return step(0)(request)
}

func (r *Runtime) retryPlanFor(options CallOptions) retryPlan {
	if options.Retry != nil {
		return options.Retry.plan()
	}
	return r.Retry.plan()
}

// closeStream closes the body of a streamed response that is not handed to the caller (a failed call).
func closeStream(response Response) {
	if response.Stream != nil {
		_ = response.Stream.Close()
	}
}

// Call sends one operation through the middleware chain and returns the 2xx response, or the error for any other.
func Call(goContext context.Context, runtime *Runtime, spec OperationSpec, args Args, opts ...CallOption) (Response, error) {
	if goContext == nil {
		goContext = context.Background()
	}
	options := CallOptions{}
	for _, option := range opts {
		option(&options)
	}
	if err := runtime.APIVersion.Check(spec.Name, spec.Since); err != nil {
		return Response{}, err
	}
	request, err := buildRequest(runtime, spec, args, options)
	if err != nil {
		return Response{}, err
	}
	timeout := runtime.TimeoutMs
	if options.TimeoutMs.Set {
		timeout = options.TimeoutMs
	}
	plan := runtime.retryPlanFor(options)
	if options.IdempotencyKey != "" {
		request = request.WithHeader(plan.header, options.IdempotencyKey)
	}
	// One attempt follows redirects; the retry loop sits around it and the observer counts attempts between them.
	maxRedirects := runtime.MaxRedirects.Or(DefaultMaxRedirects)
	send := func(current Request) (Response, error) {
		return FollowRedirects(maxRedirects, func(hop Request) (Response, error) {
			return runtime.Transport.Send(goContext, hop, SendOptions{TimeoutMs: timeout, Stream: spec.Result == KindEvents || spec.Result == KindStream})
		}, current)
	}
	state := runtime.State
	if state == nil {
		state = NewState(runtime.Clock)
	}
	emit := Emitter(runtime.Listeners)
	observer := observeCall(emit, runtime.Clock, runtime.Tracer, OperationInfo{Name: spec.Name, Method: spec.Method, Path: spec.Path}, request)
	base := Context{
		Go:        goContext,
		Operation: OperationInfo{Name: spec.Name, Method: spec.Method, Path: spec.Path},
		Clock:     runtime.Clock,
		State:     state,
		SDK:       runtime.SDK,
		TimeoutMs: timeout,
		emit:      emit,
		send:      send,
	}
	entries := make([]MiddlewareEntry, 0, len(runtime.Middleware))
	for _, entry := range runtime.Middleware {
		if indexOf(spec.Skip, entry.Name) < 0 {
			entries = append(entries, entry)
		}
	}
	for _, name := range spec.Use {
		entry, ok := runtime.Registry[name]
		if !ok {
			return Response{}, &MissingMiddlewareError{Name: name}
		}
		entries = append(entries, entry)
	}
	entries = append(entries, runtime.UserMiddleware...)
	handlers := make([]func(Request, Next) (Response, error), len(entries))
	for i, entry := range entries {
		run := entry.Run
		handlers[i] = func(current Request, next Next) (Response, error) { return run(current, next, base) }
	}
	attempt := observer.wrap(send)
	last := func(current Request) (Response, error) {
		return sendWithRetries(goContext, runtime.Clock, plan, current, attempt)
	}
	response, err := runPipeline(handlers, observer.request, last)
	if err != nil {
		closeStream(response)
		observer.fail(err)
		return Response{}, err
	}
	if response.Status < 200 || response.Status > 299 {
		closeStream(response)
		failure := errorFor(spec, response)
		observer.fail(failure)
		return response, failure
	}
	observer.ok(response)
	return response, nil
}

// MissingMiddlewareError reports an operation that uses a middleware the client does not have.
type MissingMiddlewareError struct {
	Name string
}

func (e *MissingMiddlewareError) Error() string {
	return "unknown middleware " + e.Name
}

// Result is a call's decoded data and the response it came from.
type Result[T any] struct {
	Data     T
	Response Response
}

// @end
