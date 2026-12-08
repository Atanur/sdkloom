// @requirement SDKL-ERR-001
// @requirement SDKL-VERSION-001
// @requirement SDKL-PIPE-001
// @requirement SDKL-PIPE-002
// @requirement SDKL-JSON-002
// @requirement SDKL-HTTP-007
// @requirement SDKL-HTTP-008
// @requirement SDKL-HTTP-010
// @requirement SDKL-HTTP-013
package sdkruntime

import (
	"context"
	"errors"
	"strings"
	"sync"
	"testing"
)

var getItem = OperationSpec{Name: "getItem", Method: "GET", Path: "/v1/items/{id}", Result: KindJSON}

type notFound struct{ *APIError }

func runtimeWith(transport *MockTransport, middleware ...MiddlewareEntry) *Runtime {
	return &Runtime{BaseURL: "https://api.test", Transport: transport, Clock: NewFakeClock(0), Middleware: middleware, SDK: SdkInfo{"acme", "1.0.0", "go"}}
}

func TestACallSendsURLHeadersAndBody(t *testing.T) {
	transport := NewMockTransport()
	transport.Route("POST", "/v1/items/{id}", nil).ReplyJSON(201, map[string]any{"ok": true})
	spec := OperationSpec{Name: "putItem", Method: "POST", Path: "/v1/items/{id}", Body: KindJSON, Result: KindJSON}

	response, err := Call(context.Background(), runtimeWith(transport), spec, Args{
		Path:    map[string]any{"id": "a 1"},
		Query:   []QueryParam{{"expand", []any{"x", "y"}}},
		Headers: []QueryParam{{"x-trace", "t1"}, {"x-none", nil}},
		Body:    map[string]any{"name": "ş"},
	}, WithHeader("x-extra", "e"))

	if err != nil || response.Status != 201 {
		t.Fatalf("%v %v", response, err)
	}
	sent := transport.Calls()[0]
	if sent.URL != "https://api.test/v1/items/a%201?expand=x&expand=y" || string(sent.Body) != `{"name":"ş"}` {
		t.Fatalf("sent %s %s", sent.URL, sent.Body)
	}
	for name, want := range map[string]string{"accept": "application/json", "content-type": "application/json", "x-trace": "t1", "x-extra": "e"} {
		if got := sent.Header(name); got == nil || *got != want {
			t.Errorf("header %s: %v", name, got)
		}
	}
	if sent.Header("x-none") != nil {
		t.Error("a nil header is left out")
	}
}

func TestStatusesBecomeDeclaredOrGenericErrors(t *testing.T) {
	transport := NewMockTransport()
	transport.Route("GET", "/v1/items/{id}", func(r Request) bool { return r.URL == "https://api.test/v1/items/missing" }).ReplyJSON(404, map[string]any{"message": "no"})
	transport.Route("GET", "/v1/items/{id}", func(r Request) bool { return r.URL == "https://api.test/v1/items/down" }).Reply(503, []byte("down"), Header{"X-Request-Id", "req_1"})
	spec := getItem
	spec.Errors = map[int]ErrorFactory{404: func(status int, body any, response Response) error {
		return notFound{NewAPIError("NotFound", status, body, response)}
	}}

	_, err := Call(context.Background(), runtimeWith(transport), spec, Args{Path: map[string]any{"id": "missing"}})
	var declared notFound
	if !errors.As(err, &declared) || declared.Status != 404 || declared.Body.(map[string]any)["message"] != "no" || declared.Retryable() {
		t.Fatalf("got %#v", err)
	}
	_, err = Call(context.Background(), runtimeWith(transport), spec, Args{Path: map[string]any{"id": "down"}})
	var generic *APIError
	if !errors.As(err, &generic) || generic.Name != "ApiError" || generic.Body != "down" || !generic.Retryable() || *generic.RequestID != "req_1" {
		t.Fatalf("got %#v", err)
	}
}

func TestMiddlewareRunsInOrderWithConfigAndContext(t *testing.T) {
	transport := NewMockTransport()
	transport.Route("GET", "/v1/items/{id}", nil).Reply(503, nil).Reply(200, []byte(`{}`))
	var order []string
	var events []string
	tag := func(request Request, next Next, ctx Context) (Response, error) {
		order = append(order, ctx.Config["label"].(string)+":"+ctx.Operation.Name+":"+ctx.SDK.Language)
		return next(request.WithHeader("x-"+ctx.Config["label"].(string), "1"))
	}
	retry := func(request Request, next Next, ctx Context) (Response, error) {
		response, err := next(request)
		if err == nil && response.Status == 503 {
			ctx.Clock.Sleep(100)
			ctx.Emit("retry", map[string]any{"attempt": int64(1)})
			return next(request)
		}
		return response, err
	}
	runtime := runtimeWith(transport, Entry("sdk", tag, map[string]any{"label": "sdk"}), Entry("retry", retry, nil))
	runtime.Registry = map[string]MiddlewareEntry{"op": Entry("op", tag, map[string]any{"label": "op"})}
	runtime.UserMiddleware = []MiddlewareEntry{Entry("user", tag, map[string]any{"label": "user"})}
	runtime.Listeners = []EventListener{func(name string, _ map[string]any) { events = append(events, name) }}
	spec := getItem
	spec.Use = []string{"op"}

	response, err := Call(context.Background(), runtime, spec, Args{Path: map[string]any{"id": "1"}})

	if err != nil || response.Status != 200 {
		t.Fatalf("%v %v", response, err)
	}
	want := []string{"sdk:getItem:go", "op:getItem:go", "user:getItem:go", "op:getItem:go", "user:getItem:go"}
	if len(order) != len(want) || order[0] != want[0] || order[2] != want[2] || order[4] != want[4] {
		t.Fatalf("order %v", order)
	}
	if runtime.Clock.Now() != 100 || len(events) != 4 || events[1] != "retry" {
		t.Fatalf("clock %d events %v", runtime.Clock.Now(), events)
	}
	if sent := transport.Calls()[1]; sent.Header("x-sdk") == nil || sent.Header("x-op") == nil || sent.Header("x-user") == nil {
		t.Fatal("every middleware's header reached the transport")
	}
}

func TestAMiddlewareCanAnswerWithoutTheTransport(t *testing.T) {
	cached := func(Request, Next, Context) (Response, error) { return Response{Status: 200, Body: []byte(`{"cached":true}`)}, nil }
	transport := NewMockTransport()

	response, err := Call(context.Background(), runtimeWith(transport, Entry("cache", cached, nil)), getItem, Args{Path: map[string]any{"id": "x"}})

	if err != nil || string(response.Body) != `{"cached":true}` || len(transport.Calls()) != 0 {
		t.Fatalf("%v %v", response, err)
	}
}

func TestListenersThatPanicAreReportedNotPropagated(t *testing.T) {
	var seen []string
	emit := Emitter([]EventListener{
		func(name string, fields map[string]any) {
			if name != ListenerError {
				panic("boom")
			}
		},
		func(name string, fields map[string]any) { seen = append(seen, name+" "+JsStr(fields["error"])) },
	})

	emit("http.request", map[string]any{})

	if len(seen) != 2 || seen[0] != "http.request null" || seen[1] != "sdkloom.listener_error boom" {
		t.Fatalf("seen %v", seen)
	}
}

func TestStateIsSafeForConcurrentUseAndExpires(t *testing.T) {
	clock := NewFakeClock(0)
	state := NewState(clock)
	var group sync.WaitGroup
	for i := 0; i < 8; i++ {
		group.Add(1)
		go func(i int) {
			defer group.Done()
			state.Set("k", i)
			_ = state.Get("k")
		}(i)
	}
	group.Wait()
	state.Set("token", "t", 1000)
	clock.Advance(999)
	if state.Get("token") != "t" {
		t.Fatal("still valid")
	}
	clock.Advance(1)
	if state.Get("token") != nil {
		t.Fatal("expired")
	}
	state.Set("x", 1)
	state.Delete("x")
	if state.Get("x") != nil {
		t.Fatal("deleted")
	}
}

func TestAPIVersionRefusesNewerOperationsAndUnknownVersions(t *testing.T) {
	version := &APIVersion{Header: "api-version", Value: "2024-06-20", Values: []string{"2024-06-20", "2025-01-01"}}
	if version.Check("getOrder", "2024-06-20") != nil || version.Check("getOrder", "") != nil || (*APIVersion)(nil).Check("getOrder", "x") != nil {
		t.Fatal("refused an available operation")
	}
	var argument *ArgumentError
	if err := version.Check("refundOrder", "2025-01-01"); !errors.As(err, &argument) || argument.Message != "refundOrder needs API version 2025-01-01 or later; this client uses 2024-06-20" {
		t.Fatal(err)
	}
	if err := (&APIVersion{Header: "api-version", Value: "1999", Values: version.Values}).Check("getOrder", ""); err == nil {
		t.Fatal("accepted an unknown version")
	}
}

func sendSpec(t *testing.T, spec OperationSpec, args Args) Request {
	t.Helper()
	transport := NewMockTransport()
	transport.Route(spec.Method, spec.Path, nil).Reply(204, nil)
	if _, err := Call(context.Background(), runtimeWith(transport), spec, args); err != nil {
		t.Fatal(err)
	}
	return transport.Calls()[0]
}

func TestAFormBodyIsSentUrlencodedWithTheWireNamesSorted(t *testing.T) {
	sent := sendSpec(t, OperationSpec{Name: "op", Method: "POST", Path: "/op", Body: KindForm}, Args{Body: map[string]any{"scope": []any{"a", "b"}, "grant_type": "x y"}})

	if got := sent.Header("content-type"); got == nil || *got != "application/x-www-form-urlencoded" || string(sent.Body) != "grant_type=x+y&scope=a&scope=b" {
		t.Fatalf("%v %q", got, sent.Body)
	}
}

func TestContentTypeAndAcceptReplaceTheDefaults(t *testing.T) {
	json := sendSpec(t, OperationSpec{Name: "op", Method: "POST", Path: "/op", Body: KindJSON, ContentType: "application/merge-patch+json", Accept: "application/vnd.api+json", Result: KindJSON}, Args{Body: map[string]any{"a": int64(1)}})
	bytes := sendSpec(t, OperationSpec{Name: "op", Method: "POST", Path: "/op", Body: KindBytes, ContentType: "image/png"}, Args{Body: []byte("1")})
	text := sendSpec(t, OperationSpec{Name: "op", Method: "GET", Path: "/op", Result: KindText, Accept: "text/csv"}, Args{})

	for _, check := range []struct {
		request    Request
		name, want string
	}{
		{json, "content-type", "application/merge-patch+json"}, {json, "accept", "application/vnd.api+json"}, {bytes, "content-type", "image/png"}, {text, "accept", "text/csv"},
	} {
		if got := check.request.Header(check.name); got == nil || *got != check.want {
			t.Errorf("%s: %v", check.name, got)
		}
	}
}

func TestNoContentIsA204A205OrAnEmptyBody(t *testing.T) {
	for response, want := range map[int]bool{204: true, 205: true, 200: false} {
		if got := NoContent(Response{Status: response, Body: []byte("x")}); got != (want && response != 200) {
			t.Errorf("%d: %v", response, got)
		}
	}
	if !NoContent(Response{Status: 200}) || NoContent(Response{Status: 200, Body: []byte("x")}) {
		t.Error("an empty body is no content, a body is not")
	}
	var decode *DecodeError
	if err := NoBodyError(Response{Status: 204}); !errors.As(err, &decode) || decode.Message != "expected a JSON body, got none (status 204)" {
		t.Fatal(err)
	}
}

func TestATypedMultipartBodyIsCheckedBeforeTheRequestIsSent(t *testing.T) {
	transport := NewMockTransport()
	transport.Route("POST", "/op", nil).Reply(204, nil)
	spec := OperationSpec{Name: "op", Method: "POST", Path: "/op", Body: KindMultipart, Parts: []PartSpec{{Name: "file", File: true, ContentType: "text/csv"}}}

	_, err := Call(context.Background(), runtimeWith(transport), spec, Args{Body: MultipartForm{}})
	var argument *ArgumentError
	if !errors.As(err, &argument) || len(transport.Calls()) != 0 {
		t.Fatal(err, transport.Calls())
	}
	if _, err := Call(context.Background(), runtimeWith(transport), spec, Args{Body: MultipartForm{Parts: []MultipartPart{{Name: "file", Filename: "a.csv"}}}}); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(transport.Calls()[0].Body), "Content-Type: text/csv") {
		t.Fatalf("%s", transport.Calls()[0].Body)
	}
}
