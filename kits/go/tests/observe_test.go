// @requirement SDKL-OBS-001
// @requirement SDKL-OBS-002
// @requirement SDKL-OBS-003
// @requirement SDKL-ERR-002
package sdkruntime

import (
	"context"
	"errors"
	"reflect"
	"strings"
	"testing"
)

const (
	traceID = "0af7651916cd43dd8448eb211c80319c"
	spanID  = "b7ad6b7169203331"
)


type seenEvent struct {
	name   string
	fields map[string]any
}

type recorder struct{ events []seenEvent }

func (r *recorder) listener(name string, fields map[string]any) {
	r.events = append(r.events, seenEvent{name, fields})
}

func (r *recorder) names() []string {
	names := make([]string, len(r.events))
	for i, event := range r.events {
		names[i] = event.name
	}
	return names
}

func (r *recorder) named(name string) []map[string]any {
	var found []map[string]any
	for _, event := range r.events {
		if event.name == name {
			found = append(found, event.fields)
		}
	}
	return found
}

func respond(status int, headers ...string) Response {
	response := Response{Status: status, Body: []byte("{}")}
	for i := 0; i < len(headers); i += 2 {
		response.Headers = append(response.Headers, Header{Name: headers[i], Value: headers[i+1]})
	}
	return response
}

func observed(clock Clock, transport TransportFunc, tracer Tracer, middleware ...MiddlewareEntry) (*Runtime, *recorder) {
	seen := &recorder{}
	return &Runtime{BaseURL: "https://api.test/v1", Transport: transport, Clock: clock, Middleware: middleware, Listeners: []EventListener{seen.listener}, Tracer: tracer}, seen
}

func call(runtime *Runtime, options ...CallOption) (Response, error) {
	args := Args{Path: map[string]any{"id": "o1"}, Query: []QueryParam{{"key", "secret"}}}
	return Call(context.Background(), runtime, OperationSpec{Name: "getOrder", Method: "GET", Path: "/orders/{id}", Result: KindJSON}, args, options...)
}

func TestASuccessfulCallReportsStartAndEndWithRequestIDAndDuration(t *testing.T) {
	clock := NewFakeClock(100)
	runtime, seen := observed(clock, func(ctx context.Context, request Request, options SendOptions) (Response, error) {
		clock.Advance(42)
		return respond(200, "X-Amzn-RequestId", "amz-1"), nil
	}, nil)
	if _, err := call(runtime); err != nil {
		t.Fatal(err)
	}
	base := map[string]any{"operation": "getOrder", "method": "GET", "path": "/orders/{id}", "url": "https://api.test/v1/orders/o1"}
	start := map[string]any{"attempt": 1}
	end := map[string]any{"attempt": 1, "status": 200, "requestId": "amz-1", "durationMs": int64(42)}
	for key, value := range base {
		start[key], end[key] = value, value
	}
	want := []seenEvent{{"request.start", start}, {"request.end", end}}
	if !reflect.DeepEqual(seen.events, want) {
		t.Fatalf("got %v\nwant %v", seen.events, want)
	}
}

func TestANon2xxResponseReportsRequestError(t *testing.T) {
	runtime, seen := observed(NewFakeClock(0), func(ctx context.Context, request Request, options SendOptions) (Response, error) {
		return respond(503, "request-id", "r-9"), nil
	}, nil)
	_, err := call(runtime)
	var api *APIError
	if !errors.As(err, &api) || err.Error() != "ApiError: HTTP 503 (request id r-9)" {
		t.Fatalf("%v", err)
	}
	failed := seen.named("request.error")
	if !reflect.DeepEqual(seen.names(), []string{"request.start", "request.error"}) || failed[0]["status"] != 503 || failed[0]["requestId"] != "r-9" || failed[0]["error"] != err.Error() {
		t.Fatalf("%v", seen.events)
	}
}

func TestATransportFailureReportsRequestErrorWithoutAStatus(t *testing.T) {
	runtime, seen := observed(NewFakeClock(0), func(ctx context.Context, request Request, options SendOptions) (Response, error) {
		return Response{}, errors.New("socket closed")
	}, nil)
	if _, err := call(runtime); err == nil {
		t.Fatal("expected an error")
	}
	failed := seen.named("request.error")[0]
	if _, has := failed["status"]; has || failed["error"] != "socket closed" || !reflect.DeepEqual(seen.names(), []string{"request.start", "request.error"}) {
		t.Fatalf("%v", seen.events)
	}
}

func TestEveryFurtherAttemptReportsRequestRetryAndCtxSendIsNoAttempt(t *testing.T) {
	calls := 0
	transport := func(ctx context.Context, request Request, options SendOptions) (Response, error) {
		if request.Header("x-token") != nil {
			return respond(200), nil
		}
		calls++
		if calls == 1 {
			return Response{}, errors.New("reset")
		}
		if calls == 2 {
			return respond(500), nil
		}
		return respond(200), nil
	}
	retry := Entry("retry", func(request Request, next Next, ctx Context) (Response, error) {
		if _, err := ctx.Send(request.WithHeader("x-token", "1")); err != nil {
			return Response{}, err
		}
		for attempt := 0; attempt < 3; attempt++ {
			if response, err := next(request); err == nil && response.Status < 500 {
				return response, nil
			}
		}
		return Response{}, errors.New("gave up")
	}, nil)
	runtime, seen := observed(NewFakeClock(0), transport, nil, retry)
	if _, err := call(runtime); err != nil {
		t.Fatal(err)
	}
	retries := seen.named("request.retry")
	if len(retries) != 2 || retries[0]["attempt"] != 2 || retries[0]["error"] != "reset" || retries[1]["attempt"] != 3 || retries[1]["status"] != 500 {
		t.Fatalf("%v", retries)
	}
	if last := seen.events[len(seen.events)-1]; last.name != "request.end" || last.fields["attempt"] != 3 {
		t.Fatalf("%v", last)
	}
}

func TestAListenerThatPanicsNeverBreaksTheCall(t *testing.T) {
	var names []string
	runtime := &Runtime{BaseURL: "https://api.test/v1", Clock: NewFakeClock(0), Transport: TransportFunc(func(ctx context.Context, request Request, options SendOptions) (Response, error) {
		return respond(200), nil
	}), Listeners: []EventListener{
		func(string, map[string]any) { panic("boom") },
		func(name string, _ map[string]any) { names = append(names, name) },
	}}
	if _, err := call(runtime); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(names, []string{"request.start", "sdkloom.listener_error", "request.end", "sdkloom.listener_error"}) {
		t.Fatalf("%v", names)
	}
}

type fakeTracer struct {
	traceparent string
	failStart   bool
	failEnd     bool
	started     []string
	attributes  []map[string]any
	ended       []SpanResult
}

type fakeSpan struct{ tracer *fakeTracer }

func (t *fakeTracer) StartSpan(name string, attributes map[string]any) Span {
	if t.failStart {
		panic("no collector")
	}
	t.started = append(t.started, name)
	t.attributes = append(t.attributes, attributes)
	return fakeSpan{t}
}

func (s fakeSpan) Traceparent() string { return s.tracer.traceparent }

func (s fakeSpan) End(result SpanResult) {
	if s.tracer.failEnd {
		panic("end failed")
	}
	s.tracer.ended = append(s.tracer.ended, result)
}

func TestTheSpanTraceparentIsSentAndTheSpanEndsWithTheResult(t *testing.T) {
	var sent []*string
	tracer := &fakeTracer{}
	tracer.traceparent, _ = FormatTraceparent(traceID, spanID, true)
	runtime, _ := observed(NewFakeClock(0), func(ctx context.Context, request Request, options SendOptions) (Response, error) {
		sent = append(sent, request.Header("traceparent"))
		return respond(200), nil
	}, tracer)
	if _, err := call(runtime); err != nil {
		t.Fatal(err)
	}
	if len(sent) != 1 || sent[0] == nil || *sent[0] != "00-"+traceID+"-"+spanID+"-01" {
		t.Fatalf("%v", sent)
	}
	if !reflect.DeepEqual(tracer.started, []string{"GET /orders/{id}"}) || tracer.attributes[0]["url.full"] != "https://api.test/v1/orders/o1" || tracer.attributes[0]["sdkloom.operation"] != "getOrder" {
		t.Fatalf("%v %v", tracer.started, tracer.attributes)
	}
	if !reflect.DeepEqual(tracer.ended, []SpanResult{{Status: 200, Attempts: 1}}) {
		t.Fatalf("%v", tracer.ended)
	}
}

func TestAFailedCallEndsTheSpanWithTheError(t *testing.T) {
	tracer := &fakeTracer{}
	runtime, _ := observed(NewFakeClock(0), func(ctx context.Context, request Request, options SendOptions) (Response, error) {
		return respond(404, "x-request-id", "r1"), nil
	}, tracer)
	if _, err := call(runtime); err == nil {
		t.Fatal("expected an error")
	}
	want := SpanResult{Status: 404, RequestID: "r1", Attempts: 1, Error: "ApiError: HTTP 404 (request id r1)"}
	if !reflect.DeepEqual(tracer.ended, []SpanResult{want}) {
		t.Fatalf("%v", tracer.ended)
	}
}

func TestATraceparentTheCallerSetIsKeptAndATracerThatPanicsNeverBreaksTheCall(t *testing.T) {
	var sent []string
	transport := func(ctx context.Context, request Request, options SendOptions) (Response, error) {
		if header := request.Header("traceparent"); header != nil {
			sent = append(sent, *header)
		}
		return respond(200), nil
	}
	mine := "00-11111111111111111111111111111111-2222222222222222-00"
	runtime, _ := observed(NewFakeClock(0), transport, &fakeTracer{traceparent: NewTraceparent()})
	if _, err := call(runtime, WithHeader("traceparent", mine)); err != nil || !reflect.DeepEqual(sent, []string{mine}) {
		t.Fatalf("%v %v", err, sent)
	}
	broken, seen := observed(NewFakeClock(0), transport, &fakeTracer{failStart: true})
	ending, seenEnd := observed(NewFakeClock(0), transport, &fakeTracer{failEnd: true})
	for _, runtime := range []*Runtime{broken, ending} {
		if _, err := call(runtime); err != nil {
			t.Fatal(err)
		}
	}
	if got := seen.named("sdkloom.listener_error"); len(got) != 1 || got[0]["event"] != "tracer.startSpan" || got[0]["error"] != "no collector" {
		t.Fatalf("%v", got)
	}
	if got := seenEnd.named("sdkloom.listener_error"); len(got) != 1 || got[0]["event"] != "tracer.end" || got[0]["error"] != "end failed" {
		t.Fatalf("%v", got)
	}
}

type panickySpanTracer struct{}

type panickySpan struct{}

func (panickySpanTracer) StartSpan(string, map[string]any) Span { return panickySpan{} }
func (panickySpan) Traceparent() string                         { panic("no traceparent") }
func (panickySpan) End(SpanResult)                              {}

func TestATracerWhoseSpanPanicsOnItsTraceparentStillSendsTheRequest(t *testing.T) {
	runtime, seen := observed(NewFakeClock(0), func(ctx context.Context, request Request, options SendOptions) (Response, error) {
		return respond(200), nil
	}, panickySpanTracer{})
	if _, err := call(runtime); err != nil {
		t.Fatal(err)
	}
	if got := seen.named("sdkloom.listener_error"); len(got) != 1 || got[0]["event"] != "tracer.traceparent" {
		t.Fatalf("%v", got)
	}
}

func TestTraceparentIsFormattedAndParsedTheW3CWay(t *testing.T) {
	text, err := FormatTraceparent(traceID, spanID, false)
	if err != nil || text != "00-"+traceID+"-"+spanID+"-00" {
		t.Fatalf("%q %v", text, err)
	}
	parsed, ok := ParseTraceparent("00-" + traceID + "-" + spanID + "-01")
	if !ok || parsed != (Traceparent{TraceID: traceID, SpanID: spanID, Sampled: true}) {
		t.Fatalf("%v %v", parsed, ok)
	}
	if parsed, _ := ParseTraceparent("00-" + traceID + "-" + spanID + "-00"); parsed.Sampled {
		t.Fatal("sampled")
	}
	if _, ok := ParseTraceparent("01-" + traceID + "-" + spanID + "-01-extra"); !ok {
		t.Fatal("a newer version may append fields")
	}
	bad := []string{"", "garbage", "ff-" + traceID + "-" + spanID + "-01", "00-" + traceID + "-" + spanID + "-01-extra", "00-" + strings.Repeat("0", 32) + "-" + spanID + "-01",
		"00-" + traceID + "-" + strings.Repeat("0", 16) + "-01", "00-" + strings.ToUpper(traceID) + "-" + spanID + "-01", "00-" + traceID[2:] + "-" + spanID + "-01", "00-" + traceID + "-" + spanID + "-1"}
	for _, value := range bad {
		if _, ok := ParseTraceparent(value); ok {
			t.Errorf("accepted %q", value)
		}
	}
	if _, err := FormatTraceparent("zz", spanID, true); err == nil || !strings.Contains(err.Error(), "trace id") {
		t.Errorf("%v", err)
	}
	if _, err := FormatTraceparent(traceID, strings.Repeat("0", 16), true); err == nil || !strings.Contains(err.Error(), "span id") {
		t.Errorf("%v", err)
	}
	if len(NewTraceID()) != 32 || len(NewSpanID()) != 16 || NewTraceID() == NewTraceID() {
		t.Error("random ids")
	}
	if _, ok := ParseTraceparent(NewTraceparent()); !ok {
		t.Error("a new traceparent parses")
	}
}

func TestURLsLoseTheirQueryAndFragmentAndLogListenerMapsLevels(t *testing.T) {
	if SafeURL("https://a.test/x?key=secret#top") != "https://a.test/x" || SafeURL("https://a.test/x#top?x") != "https://a.test/x" || SafeURL("https://a.test/x") != "https://a.test/x" {
		t.Fatal("SafeURL")
	}
	var lines []string
	listener := LogListener(func(level, name string, fields map[string]any) { lines = append(lines, level+" "+name) })
	for _, name := range []string{"request.start", "request.retry", "request.error", "request.end"} {
		listener(name, nil)
	}
	if !reflect.DeepEqual(lines, []string{"info request.start", "warn request.retry", "error request.error", "info request.end"}) {
		t.Fatalf("%v", lines)
	}
}

func TestTheRequestIDIsTheFirstOfTheThreeHeadersInAnyLetterCase(t *testing.T) {
	id := func(headers ...string) string {
		if found := RequestIDOf(respond(500, headers...)); found != nil {
			return *found
		}
		return "<none>"
	}
	cases := map[string][]string{
		"a":      {"X-Amzn-RequestId", "c", "Request-Id", "b", "X-Request-ID", "a"},
		"b":      {"X-Amzn-RequestId", "c", "Request-Id", "b"},
		"c":      {"x-amzn-requestid", "c"},
		"<none>": {},
	}
	for want, headers := range cases {
		if got := id(headers...); got != want {
			t.Errorf("got %s want %s", got, want)
		}
	}
	if got := id("x-request-id", "", "request-id", "b"); got != "b" {
		t.Errorf("an empty header is skipped: %s", got)
	}
	if message := NewAPIError("ApiError", 500, nil, respond(500)).Error(); message != "ApiError: HTTP 500" {
		t.Error(message)
	}
	if message := NewAPIError("NotFound", 404, nil, respond(404, "x-request-id", "r1")).Error(); message != "NotFound: HTTP 404 (request id r1)" {
		t.Error(message)
	}
}

func TestEveryListenerHearsEveryEventInOrder(t *testing.T) {
	var first, second []string
	runtime := &Runtime{BaseURL: "https://api.test/v1", Clock: NewFakeClock(0), Transport: TransportFunc(func(ctx context.Context, request Request, options SendOptions) (Response, error) {
		return respond(200), nil
	}), Listeners: []EventListener{
		func(name string, _ map[string]any) { first = append(first, name) },
		func(name string, _ map[string]any) { second = append(second, name) },
	}}
	if _, err := call(runtime); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(first, []string{"request.start", "request.end"}) || !reflect.DeepEqual(second, first) {
		t.Fatalf("%v %v", first, second)
	}
}
