// @requirement SDKL-RETRY-001
// @requirement SDKL-RETRY-002
// @requirement SDKL-RETRY-003
// @requirement SDKL-ERR-004
// @requirement SDKL-CALL-001
// @requirement SDKL-LIFE-001
// @requirement SDKL-LIFE-002
// @requirement SDKL-HTTP-015
package sdkruntime

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"reflect"
	"regexp"
	"sync"
	"testing"
	"time"
)

// scriptedTransport answers with its steps in order (the last one repeats) and records every request and its options.
type scriptedTransport struct {
	mutex   sync.Mutex
	steps   []scriptedStep
	sent    []Request
	options []SendOptions
}

type scriptedStep struct {
	response Response
	err      error
}

func answer(status int, headers ...Header) scriptedStep {
	return scriptedStep{response: Response{Status: status, Headers: headers, Body: []byte(`{}`)}}
}

func failure(reason string) scriptedStep {
	return scriptedStep{err: &TransportError{Reason: reason, Cause: errors.New(reason)}}
}

func newScripted(steps ...scriptedStep) *scriptedTransport {
	return &scriptedTransport{steps: steps}
}

func (s *scriptedTransport) Send(_ context.Context, request Request, options SendOptions) (Response, error) {
	s.mutex.Lock()
	defer s.mutex.Unlock()
	index := len(s.sent)
	if index > len(s.steps)-1 {
		index = len(s.steps) - 1
	}
	s.sent = append(s.sent, request)
	s.options = append(s.options, options)
	return s.steps[index].response, s.steps[index].err
}

func (s *scriptedTransport) urls() []string {
	urls := make([]string, len(s.sent))
	for i, request := range s.sent {
		urls[i] = request.URL
	}
	return urls
}

func retrying(transport Transport, clock Clock, policy RetryPolicy) *Runtime {
	return &Runtime{BaseURL: "https://api.test", Transport: transport, Clock: clock, Retry: policy}
}

var createItem = OperationSpec{Name: "createItem", Method: "POST", Path: "/v1/items", Body: KindJSON, Result: KindJSON}

func noJitter(maxRetries int, initialMs int64) RetryPolicy {
	return RetryPolicy{MaxRetries: maxRetries, InitialDelayMs: Some(initialMs), Jitter: Some(false)}
}

func callGet(runtime *Runtime, opts ...CallOption) (Response, error) {
	return Call(context.Background(), runtime, getItem, Args{Path: map[string]any{"id": "1"}}, opts...)
}

func TestRetriesAServerErrorWithExponentialBackoffOnTheClock(t *testing.T) {
	transport := newScripted(answer(503), answer(503), answer(200))
	clock := NewFakeClock(0)
	var attempts []any
	runtime := retrying(transport, clock, noJitter(3, 100))
	runtime.Listeners = []EventListener{func(name string, fields map[string]any) {
		if name == RequestRetry {
			attempts = append(attempts, fields["attempt"])
		}
	}}

	response, err := callGet(runtime)

	if err != nil || response.Status != 200 || len(transport.sent) != 3 || clock.Now() != 300 {
		t.Fatalf("%v %v sent %d, waited %d", response, err, len(transport.sent), clock.Now())
	}
	if !reflect.DeepEqual(attempts, []any{2, 3}) {
		t.Fatalf("request.retry events %v", attempts)
	}
}

func TestRetriesAreOffByDefault(t *testing.T) {
	transport := newScripted(answer(503), answer(200))

	_, err := callGet(retrying(transport, NewFakeClock(0), RetryPolicy{}))

	var api *APIError
	if !errors.As(err, &api) || api.Status != 503 || len(transport.sent) != 1 {
		t.Fatalf("%v sent %d", err, len(transport.sent))
	}
}

func TestAnErrorIsFinalAfterMaxRetriesAndTheBackoffIsCapped(t *testing.T) {
	transport := newScripted(answer(500))
	clock := NewFakeClock(0)
	policy := noJitter(3, 100)
	policy.MaxDelayMs = Some[int64](250)

	_, err := callGet(retrying(transport, clock, policy))

	var api *APIError
	if !errors.As(err, &api) || len(transport.sent) != 4 || clock.Now() != 100+200+250 {
		t.Fatalf("%v sent %d, waited %d", err, len(transport.sent), clock.Now())
	}
}

func TestStatusesThatAreRetryable(t *testing.T) {
	for status, want := range map[int]bool{400: false, 404: false, 408: true, 409: false, 429: true, 499: false, 500: true, 503: true, 599: true} {
		if got := NewAPIError("ApiError", status, nil, Response{Status: status}).Retryable(); got != want {
			t.Errorf("%d retryable %v", status, got)
		}
		transport := newScripted(answer(status), answer(200))
		_, _ = callGet(retrying(transport, NewFakeClock(0), noJitter(1, 1)))
		if retried := len(transport.sent) == 2; retried != want {
			t.Errorf("%d retried %v", status, retried)
		}
	}
}

func TestATransportErrorIsRetryableUnlessCancelled(t *testing.T) {
	for reason, want := range map[string]bool{ReasonNetwork: true, ReasonTimeout: true, ReasonCancelled: false} {
		if got := (&TransportError{Reason: reason}).Retryable(); got != want {
			t.Errorf("%s retryable %v", reason, got)
		}
		transport := newScripted(failure(reason), answer(200))
		_, _ = callGet(retrying(transport, NewFakeClock(0), noJitter(1, 1)))
		if retried := len(transport.sent) == 2; retried != want {
			t.Errorf("%s retried %v", reason, retried)
		}
	}
}

func TestJitterScalesEachWaitByAFactorFromHalfToOne(t *testing.T) {
	defer func(original func() float64) { randomUnit = original }(randomUnit)
	for random, want := range map[float64]int64{0: 500, 0.5: 750, 0.999999: 999} {
		randomUnit = func() float64 { return random }
		clock := NewFakeClock(0)

		_, _ = callGet(retrying(newScripted(answer(503), answer(200)), clock, RetryPolicy{MaxRetries: 1, InitialDelayMs: Some[int64](1000)}))

		if clock.Now() != want {
			t.Errorf("random %v waited %d, want %d", random, clock.Now(), want)
		}
	}
}

func TestRetryAfterReplacesTheBackoffAsSecondsOrAnHTTPDate(t *testing.T) {
	date := time.Date(2015, 10, 21, 7, 28, 0, 0, time.UTC).UnixNano() / int64(time.Millisecond)
	cases := []struct {
		name   string
		header string
		start  int64
		max    int64
		want   int64
	}{
		{"seconds", "2", 0, 30000, 2000},
		{"capped by MaxDelayMs", "120", 0, 1000, 1000},
		{"zero", "0", 0, 30000, 0},
		{"date ahead of the clock", "Wed, 21 Oct 2015 07:28:00 GMT", date - 5000, 30000, 5000},
		{"date capped", "Wed, 21 Oct 2015 07:28:00 GMT", date - 90000, 30000, 30000},
		{"date in the past", "Wed, 21 Oct 2015 07:28:00 GMT", date + 5000, 30000, 0},
		{"unreadable falls back to the backoff", "soon", 0, 30000, 100},
		{"negative is unreadable", "-5", 0, 30000, 100},
		{"huge is capped", "99999999999999999999", 0, 30000, 30000},
	}
	for _, c := range cases {
		clock := NewFakeClock(c.start)
		policy := noJitter(1, 100)
		policy.MaxDelayMs = Some(c.max)

		_, _ = callGet(retrying(newScripted(answer(429, Header{"Retry-After", c.header}), answer(200)), clock, policy))

		if waited := clock.Now() - c.start; waited != c.want {
			t.Errorf("%s: waited %d, want %d", c.name, waited, c.want)
		}
	}
}

func TestAPostWithoutAnIdempotencyKeyIsNotRetried(t *testing.T) {
	transport := newScripted(answer(503), answer(200))

	_, err := Call(context.Background(), retrying(transport, NewFakeClock(0), noJitter(2, 1)), createItem, Args{Body: map[string]any{}})

	if err == nil || len(transport.sent) != 1 {
		t.Fatalf("%v sent %d", err, len(transport.sent))
	}
}

func TestAPostWithAnIdempotencyKeyIsRetriedWithTheSameKey(t *testing.T) {
	transport := newScripted(answer(503), answer(503), answer(200))

	_, err := Call(context.Background(), retrying(transport, NewFakeClock(0), noJitter(2, 1)), createItem, Args{Body: map[string]any{}}, WithIdempotencyKey("key-1"))

	if err != nil || len(transport.sent) != 3 {
		t.Fatalf("%v sent %d", err, len(transport.sent))
	}
	for _, request := range transport.sent {
		if key := request.Header("idempotency-key"); key == nil || *key != "key-1" {
			t.Fatalf("key %v", key)
		}
	}
}

func TestTheIdempotencyHeaderCanBeRenamedAndAHeaderOfTheCallCounts(t *testing.T) {
	transport := newScripted(answer(503), answer(200))
	policy := noJitter(1, 1)
	policy.IdempotencyHeader = "X-Request-Key"

	_, err := Call(context.Background(), retrying(transport, NewFakeClock(0), policy), createItem, Args{Body: map[string]any{}}, WithIdempotencyKey("k"))
	if err != nil || len(transport.sent) != 2 || transport.sent[0].Header("x-request-key") == nil || transport.sent[0].Header("idempotency-key") != nil {
		t.Fatalf("%v %v", err, transport.sent)
	}
	again := newScripted(answer(503), answer(200))
	_, err = Call(context.Background(), retrying(again, NewFakeClock(0), noJitter(1, 1)), createItem, Args{Body: map[string]any{}}, WithHeader("Idempotency-Key", "mine"))
	if err != nil || len(again.sent) != 2 {
		t.Fatalf("a call header named like the idempotency header allows a retry: %v sent %d", err, len(again.sent))
	}
}

func TestRetryNonIdempotentRepeatsAPostWithoutAKey(t *testing.T) {
	transport := newScripted(answer(503), answer(200))
	policy := noJitter(1, 1)
	policy.RetryNonIdempotent = true

	_, err := Call(context.Background(), retrying(transport, NewFakeClock(0), policy), createItem, Args{Body: map[string]any{}})

	if err != nil || len(transport.sent) != 2 {
		t.Fatalf("%v sent %d", err, len(transport.sent))
	}
}

func TestAutoIdempotencyKeyIsOneUUIDForEveryAttemptOfAPostOrPatch(t *testing.T) {
	uuid := regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`)
	policy := noJitter(2, 1)
	policy.AutoIdempotencyKey = true

	for _, method := range []string{"POST", "PATCH"} {
		transport := newScripted(answer(503), answer(503), answer(200))
		spec := OperationSpec{Name: "change", Method: method, Path: "/v1/items", Result: KindJSON}

		_, err := Call(context.Background(), retrying(transport, NewFakeClock(0), policy), spec, Args{})

		if err != nil || len(transport.sent) != 3 {
			t.Fatalf("%s: %v sent %d", method, err, len(transport.sent))
		}
		first := transport.sent[0].Header("idempotency-key")
		if first == nil || !uuid.MatchString(*first) {
			t.Fatalf("%s: key %v", method, first)
		}
		for _, request := range transport.sent {
			if key := request.Header("idempotency-key"); key == nil || *key != *first {
				t.Fatalf("%s: the key changes: %v", method, key)
			}
		}
	}
	other, _ := Call(context.Background(), retrying(newScripted(answer(200)), NewFakeClock(0), policy), createItem, Args{Body: map[string]any{}}, WithIdempotencyKey("mine"))
	_ = other
	kept := newScripted(answer(200))
	_, _ = Call(context.Background(), retrying(kept, NewFakeClock(0), policy), createItem, Args{Body: map[string]any{}}, WithIdempotencyKey("mine"))
	if key := kept.sent[0].Header("idempotency-key"); key == nil || *key != "mine" {
		t.Fatalf("an explicit key stays: %v", key)
	}
	read := newScripted(answer(200))
	_, _ = callGet(retrying(read, NewFakeClock(0), policy))
	if read.sent[0].Header("idempotency-key") != nil {
		t.Fatal("a GET gets no key")
	}
}

func TestAPerCallPolicyReplacesTheClientsWholePolicy(t *testing.T) {
	on := newScripted(answer(503), answer(200))
	_, err := callGet(retrying(on, NewFakeClock(0), RetryPolicy{}), WithRetry(noJitter(1, 1)))
	if err != nil || len(on.sent) != 2 {
		t.Fatalf("%v sent %d", err, len(on.sent))
	}
	off := newScripted(answer(503), answer(200))
	_, err = callGet(retrying(off, NewFakeClock(0), noJitter(3, 1)), WithRetry(RetryPolicy{}))
	if err == nil || len(off.sent) != 1 {
		t.Fatalf("%v sent %d", err, len(off.sent))
	}
}

func TestTheTimeoutBoundsEachAttemptAndMiddlewareSeesIt(t *testing.T) {
	transport := newScripted(answer(503), answer(200))
	runtime := retrying(transport, NewFakeClock(0), noJitter(1, 1))
	runtime.TimeoutMs = Some[int64](7000)
	runs := 0
	var seen Opt[int64]
	runtime.Middleware = []MiddlewareEntry{{Name: "spy", Run: func(request Request, next Next, ctx Context) (Response, error) {
		runs++
		seen = ctx.TimeoutMs
		return next(request)
	}}}

	_, err := callGet(runtime, WithTimeout(250))

	if err != nil || runs != 1 || seen != Some[int64](250) {
		t.Fatalf("%v middleware ran %d times, saw %v", err, runs, seen)
	}
	for _, options := range transport.options {
		if options.TimeoutMs != Some[int64](250) {
			t.Fatalf("attempt options %v", options)
		}
	}
	bare := newScripted(answer(200))
	runtime = retrying(bare, NewFakeClock(0), RetryPolicy{})
	runtime.Middleware = []MiddlewareEntry{{Name: "spy", Run: func(request Request, next Next, ctx Context) (Response, error) {
		seen = ctx.TimeoutMs
		return next(request)
	}}}
	_, _ = callGet(runtime)
	if seen.Set {
		t.Fatalf("no timeout: %v", seen)
	}
}

// cancellingClock cancels the call's context while it sleeps, as a user cancelling during a retry wait does.
// It is a plain Clock (no SleepContext), so the loop checks the context after Sleep.
type cancellingClock struct {
	clock  *FakeClock
	cancel context.CancelFunc
}

func (c cancellingClock) Now() int64 { return c.clock.Now() }

func (c cancellingClock) Sleep(ms int64) {
	c.cancel()
}

func TestACancelledCallStopsWaitingAndIsNeverRetried(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	transport := newScripted(answer(503), answer(200))

	_, err := Call(ctx, retrying(transport, cancellingClock{NewFakeClock(0), cancel}, noJitter(3, 1000)), getItem, Args{Path: map[string]any{"id": "1"}})

	var failed *TransportError
	if !errors.As(err, &failed) || failed.Reason != ReasonCancelled || failed.Retryable() || len(transport.sent) != 1 {
		t.Fatalf("%v sent %d", err, len(transport.sent))
	}
	done, stop := context.WithCancel(context.Background())
	stop()
	clock := NewFakeClock(0)
	_, err = Call(done, retrying(newScripted(answer(503), answer(200)), clock, noJitter(3, 1000)), getItem, Args{Path: map[string]any{"id": "1"}})
	if !errors.As(err, &failed) || failed.Reason != ReasonCancelled || clock.Now() != 0 {
		t.Fatalf("a clock that takes the context stops at once: %v waited %d", err, clock.Now())
	}
}

func TestWaitUntilStopsWhenTheContextEndsDuringTheWait(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())

	_, err := WaitUntil(ctx, "pending", func(string) (string, error) { return "done", nil }, func(current string) bool { return current == "done" }, cancellingClock{NewFakeClock(0), cancel}, 10, 1000)

	if !errors.Is(err, context.Canceled) {
		t.Fatalf("%v", err)
	}
}

func TestMiddlewareRunsOnceAndTheObserverSeesEveryAttempt(t *testing.T) {
	transport := newScripted(answer(503), answer(200))
	runtime := retrying(transport, NewFakeClock(0), noJitter(1, 1))
	runs := 0
	runtime.Middleware = []MiddlewareEntry{{Name: "count", Run: func(request Request, next Next, ctx Context) (Response, error) {
		runs++
		return next(request.WithHeader("x-added", "1"))
	}}}
	var names []string
	runtime.Listeners = []EventListener{func(name string, fields map[string]any) {
		if name == RequestEnd {
			names = append(names, name)
			if fields["attempt"] != 2 {
				t.Errorf("attempt %v", fields["attempt"])
			}
		}
	}}

	_, err := callGet(runtime)

	if err != nil || runs != 1 || len(names) != 1 {
		t.Fatalf("%v middleware ran %d times", err, runs)
	}
	for _, request := range transport.sent {
		if added := request.Header("x-added"); added == nil || *added != "1" {
			t.Fatal("every attempt carries what middleware added")
		}
	}
}

type trackedStream struct {
	closed int
}

func (s *trackedStream) Read([]byte) (int, error) { return 0, errors.New("unused") }
func (s *trackedStream) Close() error             { s.closed++; return nil }

func TestAStreamOfAFailedCallIsClosed(t *testing.T) {
	stream := &trackedStream{}
	transport := TransportFunc(func(context.Context, Request, SendOptions) (Response, error) {
		return Response{Status: 200, Stream: stream}, nil
	})
	runtime := retrying(transport, NewFakeClock(0), RetryPolicy{})
	runtime.Middleware = []MiddlewareEntry{{Name: "turn", Run: func(request Request, next Next, ctx Context) (Response, error) {
		response, err := next(request)
		response.Status = 500
		return response, err
	}}}

	_, err := callGet(runtime)

	if err == nil || stream.closed != 1 {
		t.Fatalf("%v closed %d times", err, stream.closed)
	}
	closing := TransportFunc(func(context.Context, Request, SendOptions) (Response, error) {
		return Response{Stream: stream}, &TransportError{Reason: ReasonNetwork}
	})
	_, err = callGet(retrying(closing, NewFakeClock(0), RetryPolicy{}))
	if err == nil || stream.closed != 2 {
		t.Fatalf("%v closed %d times", err, stream.closed)
	}
}

func slowServer(t *testing.T, wait time.Duration) *httptest.Server {
	t.Helper()
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-time.After(wait):
			_, _ = w.Write([]byte("late"))
		case <-r.Context().Done():
		}
	}))
	t.Cleanup(s.Close)
	return s
}

func TestTheDefaultTransportNamesCancellationAndTimeoutsApart(t *testing.T) {
	s := slowServer(t, 5*time.Second)
	transport, _ := NewHTTPTransport("", nil)
	defer transport.Close()
	var failed *TransportError

	ctx, cancel := context.WithCancel(context.Background())
	time.AfterFunc(50*time.Millisecond, cancel)
	_, err := transport.Send(ctx, NewRequest("GET", s.URL), SendOptions{})
	if !errors.As(err, &failed) || failed.Reason != ReasonCancelled || failed.Retryable() || !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelled: %v", err)
	}
	deadline, stop := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer stop()
	_, err = transport.Send(deadline, NewRequest("GET", s.URL), SendOptions{})
	if !errors.As(err, &failed) || failed.Reason != ReasonTimeout || !failed.Retryable() {
		t.Fatalf("a context deadline: %v", err)
	}
	_, err = transport.Send(context.Background(), NewRequest("GET", s.URL), SendOptions{TimeoutMs: Some[int64](50)})
	if !errors.As(err, &failed) || failed.Reason != ReasonTimeout {
		t.Fatalf("the call's timeout: %v", err)
	}
}

func TestACutOffBodyIsATransportErrorThatIsRetried(t *testing.T) {
	connections := 0
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		connections++
		connection, buffer, _ := w.(http.Hijacker).Hijack()
		defer connection.Close()
		_, _ = buffer.WriteString("HTTP/1.1 200 OK\r\nContent-Length: 40\r\nConnection: close\r\n\r\n{}")
		_ = buffer.Flush()
	}))
	t.Cleanup(s.Close)
	transport, _ := NewHTTPTransport("", nil)
	defer transport.Close()
	runtime := retrying(transport, NewFakeClock(0), noJitter(1, 1))
	runtime.BaseURL = s.URL

	_, err := callGet(runtime)

	var failed *TransportError
	if !errors.As(err, &failed) || failed.Reason != ReasonNetwork || connections != 2 {
		t.Fatalf("%v after %d requests", err, connections)
	}
}

func TestTheSystemClockCountsFromTheEpochAndItsWaitEndsWithTheContext(t *testing.T) {
	clock := SystemClock()
	if now := time.Now().UnixNano() / int64(time.Millisecond); clock.Now() < now-1000 || clock.Now() > now+1000 {
		t.Fatalf("clock %d, wall clock %d", clock.Now(), now)
	}
	ctx, cancel := context.WithCancel(context.Background())
	time.AfterFunc(20*time.Millisecond, cancel)
	began := time.Now()

	err := SleepOn(ctx, clock, 5000)

	if !errors.Is(err, context.Canceled) || time.Since(began) > 2*time.Second {
		t.Fatalf("%v after %v", err, time.Since(began))
	}
	if err := SleepOn(context.Background(), clock, 1); err != nil {
		t.Fatal(err)
	}
}
