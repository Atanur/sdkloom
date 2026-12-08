// sdkloom Go kit: request lifecycle events, W3C trace context and a tracer hook. No dependencies.
package sdkruntime

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"strconv"
	"strings"
	"sync"
)

// @block       observe.lifecycle
// @summary     Built-in request lifecycle events (request.start, request.retry, request.end, request.error) with operation, method, path, query-free url, attempt, status, durationMs and requestId, a W3C traceparent formatter and parser, and a Tracer hook that adapts to OpenTelemetry or any logger without a dependency.
// @versions    >=1.18
// @source      [1] https://www.w3.org/TR/trace-context/
// @quote       [1] "The traceparent HTTP header field identifies the incoming request in a tracing system."
// @source      [2] https://pkg.go.dev/crypto/rand
// @quote       [2] "Package rand implements a cryptographically secure random number generator."
// @retrieved   2026-12-08
// @tests       tests/observe_test.go
// @requirement SDKL-OBS-001
// @requirement SDKL-OBS-002

// The lifecycle events a call reports.
const (
	RequestStart = "request.start"
	RequestRetry = "request.retry"
	RequestEnd   = "request.end"
	RequestError = "request.error"
)

const (
	traceIDLength = 32
	spanIDLength  = 16
	flagsLength   = 2
	sampledFlag   = 1
	traceParts    = 4
)

// SpanResult is what a span learns when its call finishes. Status is 0 and RequestID empty without a response; Error is empty unless the call failed.
type SpanResult struct {
	Status     int
	RequestID  string
	Attempts   int
	DurationMs int64
	Error      string
}

// Span is one traced call.
type Span interface {
	// Traceparent is sent as the traceparent header when it is not empty.
	Traceparent() string
	End(result SpanResult)
}

// Tracer starts a span per call; it adapts to OpenTelemetry (tracer.Start with the attributes) or to a logger.
type Tracer interface {
	StartSpan(name string, attributes map[string]any) Span
}

// Traceparent holds the parts of a traceparent header.
type Traceparent struct {
	TraceID string
	SpanID  string
	Sampled bool
}

func randomHex(length int) string {
	bytes := make([]byte, length/2)
	if _, err := rand.Read(bytes); err != nil {
		panic("sdkruntime: no random source: " + err.Error())
	}
	text := hex.EncodeToString(bytes)
	if strings.Trim(text, "0") == "" {
		return text[:length-1] + "1"
	}
	return text
}

// NewTraceID is a random 32-hex-digit trace id that is not all zeros.
func NewTraceID() string { return randomHex(traceIDLength) }

// NewSpanID is a random 16-hex-digit span id that is not all zeros.
func NewSpanID() string { return randomHex(spanIDLength) }

func isLowerHex(text string) bool {
	for _, char := range text {
		if (char < '0' || char > '9') && (char < 'a' || char > 'f') {
			return false
		}
	}
	return text != ""
}

func isID(value string, length int) bool {
	return len(value) == length && isLowerHex(value) && strings.Trim(value, "0") != ""
}

// FormatTraceparent is "00-<trace id>-<span id>-<flags>"; the ids must be lower-case hex of the right length and not all zeros.
func FormatTraceparent(traceID, spanID string, sampled bool) (string, error) {
	if !isID(traceID, traceIDLength) {
		return "", errors.New("trace id must be 32 lower-case hex digits and not all zeros")
	}
	if !isID(spanID, spanIDLength) {
		return "", errors.New("span id must be 16 lower-case hex digits and not all zeros")
	}
	flags := "00"
	if sampled {
		flags = "01"
	}
	return "00-" + traceID + "-" + spanID + "-" + flags, nil
}

// NewTraceparent is a new sampled traceparent with random ids.
func NewTraceparent() string {
	text, _ := FormatTraceparent(NewTraceID(), NewSpanID(), true)
	return text
}

// ParseTraceparent reads a traceparent header; ok is false when it is malformed (so a caller starts a new trace).
func ParseTraceparent(value string) (parsed Traceparent, ok bool) {
	parts := strings.Split(strings.TrimSpace(value), "-")
	if len(parts) < traceParts {
		return Traceparent{}, false
	}
	version, traceID, spanID, flags := parts[0], parts[1], parts[2], parts[3]
	if len(version) != flagsLength || !isLowerHex(version) || version == "ff" {
		return Traceparent{}, false
	}
	if version == "00" && len(parts) != traceParts {
		return Traceparent{}, false
	}
	if !isID(traceID, traceIDLength) || !isID(spanID, spanIDLength) || len(flags) != flagsLength || !isLowerHex(flags) {
		return Traceparent{}, false
	}
	bits, err := strconv.ParseUint(flags, 16, 8)
	if err != nil {
		return Traceparent{}, false
	}
	return Traceparent{TraceID: traceID, SpanID: spanID, Sampled: bits&sampledFlag == sampledFlag}, true
}

// SafeURL is the URL without its query string and fragment: both can carry credentials.
func SafeURL(url string) string {
	if cut := strings.IndexAny(url, "?#"); cut >= 0 {
		return url[:cut]
	}
	return url
}

// LogListener writes every event to log: "error" for request.error, "warn" for request.retry, else "info".
func LogListener(log func(level, name string, fields map[string]any)) EventListener {
	return func(name string, fields map[string]any) {
		level := "info"
		switch name {
		case RequestError:
			level = "error"
		case RequestRetry:
			level = "warn"
		}
		log(level, name, fields)
	}
}

var requestIDHeaders = []string{"x-request-id", "request-id", "x-amzn-requestid"}

// RequestIDOf is the request id a response carries: x-request-id, request-id or x-amzn-requestid (first found, any letter case); nil without one.
func RequestIDOf(response Response) *string {
	for _, name := range requestIDHeaders {
		if value := response.Header(name); value != nil && *value != "" {
			return value
		}
	}
	return nil
}

// callObserver reports the lifecycle of one call to the listeners and the tracer; neither can break the call.
type callObserver struct {
	emit      func(name string, fields map[string]any)
	clock     Clock
	operation OperationInfo
	startedAt int64
	span      Span
	request   Request

	mutex    sync.Mutex
	attempts int
	previous map[string]any
}

func observeCall(emit func(name string, fields map[string]any), clock Clock, tracer Tracer, operation OperationInfo, first Request) *callObserver {
	observer := &callObserver{emit: emit, clock: clock, operation: operation, startedAt: clock.Now(), request: first, previous: map[string]any{}}
	if tracer != nil {
		observer.span = observer.startSpan(tracer, first)
	}
	if observer.span != nil {
		if parent := observer.callTraceparent(); parent != "" && first.Header("traceparent") == nil {
			observer.request = first.WithHeader("traceparent", parent)
		}
	}
	emit(RequestStart, observer.base(observer.request, 1))
	return observer
}

func (o *callObserver) callTraceparent() (parent string) {
	defer func() {
		if recovered := recover(); recovered != nil {
			o.report("tracer.traceparent", recovered)
			parent = ""
		}
	}()
	return o.span.Traceparent()
}

func (o *callObserver) startSpan(tracer Tracer, first Request) (span Span) {
	defer func() {
		if recovered := recover(); recovered != nil {
			o.report("tracer.startSpan", recovered)
			span = nil
		}
	}()
	return tracer.StartSpan(o.operation.Method+" "+o.operation.Path, map[string]any{
		"http.request.method": o.operation.Method,
		"url.full":            SafeURL(first.URL),
		"sdkloom.operation":   o.operation.Name,
		"sdkloom.path":        o.operation.Path,
	})
}

func (o *callObserver) report(event string, recovered any) {
	o.emit(ListenerError, map[string]any{"event": event, "error": panicText(recovered)})
}

func (o *callObserver) base(request Request, attempt int) map[string]any {
	return map[string]any{"operation": o.operation.Name, "method": o.operation.Method, "path": o.operation.Path, "url": SafeURL(request.URL), "attempt": attempt}
}

// wrap counts transport attempts; every attempt after the first reports request.retry.
func (o *callObserver) wrap(send func(Request) (Response, error)) func(Request) (Response, error) {
	return func(current Request) (Response, error) {
		o.mutex.Lock()
		o.attempts++
		attempt, previous := o.attempts, o.previous
		o.previous = map[string]any{}
		o.mutex.Unlock()
		if attempt > 1 {
			fields := o.base(current, attempt)
			for key, value := range previous {
				fields[key] = value
			}
			o.emit(RequestRetry, fields)
		}
		response, err := send(current)
		o.mutex.Lock()
		if err != nil {
			o.previous = map[string]any{"error": err.Error()}
		} else {
			o.previous = map[string]any{"status": response.Status}
		}
		o.mutex.Unlock()
		return response, err
	}
}

func (o *callObserver) finish(event string, extra map[string]any, result SpanResult) {
	fields := o.base(o.request, result.Attempts)
	for key, value := range extra {
		fields[key] = value
	}
	fields["durationMs"] = result.DurationMs
	o.emit(event, fields)
	if o.span != nil {
		o.endSpan(result)
	}
}

func (o *callObserver) endSpan(result SpanResult) {
	defer func() {
		if recovered := recover(); recovered != nil {
			o.report("tracer.end", recovered)
		}
	}()
	o.span.End(result)
}

func (o *callObserver) counted() int {
	o.mutex.Lock()
	defer o.mutex.Unlock()
	return o.attempts
}

// ok reports a final 2xx response.
func (o *callObserver) ok(response Response) {
	extra := map[string]any{"status": response.Status}
	result := SpanResult{Status: response.Status, Attempts: o.counted(), DurationMs: o.clock.Now() - o.startedAt}
	if id := RequestIDOf(response); id != nil {
		extra["requestId"] = *id
		result.RequestID = *id
	}
	o.finish(RequestEnd, extra, result)
}

// fail reports an APIError for a non-2xx response, or any error returned on the way.
func (o *callObserver) fail(err error) {
	extra := map[string]any{"error": err.Error()}
	result := SpanResult{Attempts: o.counted(), DurationMs: o.clock.Now() - o.startedAt, Error: err.Error()}
	var apiError *APIError
	if errors.As(err, &apiError) {
		extra["status"] = apiError.Status
		result.Status = apiError.Status
		if apiError.RequestID != nil {
			extra["requestId"] = *apiError.RequestID
			result.RequestID = *apiError.RequestID
		}
	}
	o.finish(RequestError, extra, result)
}

// @end
