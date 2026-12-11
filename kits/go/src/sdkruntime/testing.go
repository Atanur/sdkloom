// sdkloom Go kit: test helpers shipped inside every generated SDK.
package sdkruntime

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/url"
	"regexp"
	"strings"
	"sync"
)

// @block       testing.mock_transport
// @summary     A transport for tests: answers requests from routes registered by method and path template, records every call (a stream body collected, so tests can read it) and fails requests no route answers.
// @versions    >=1.18
// @source      [1] https://pkg.go.dev/encoding/json
// @quote       [1] "UseNumber causes the Decoder to unmarshal a number into an interface value as a Number instead of as a float64."
// @retrieved   2026-12-05
// @tests       tests/testing_test.go
// @requirement SDKL-MOCK-001

// MockRoute answers requests for one method and path template.
type MockRoute struct {
	Method    string
	Template  string
	transport *MockTransport
	predicate func(Request) bool
	pattern   *regexp.Regexp
	answers   []any
	calls     []Request
}

// MockTransport answers requests from routes; routes added later take priority. Safe for concurrent use.
type MockTransport struct {
	mutex  sync.Mutex
	routes []*MockRoute
	calls  []Request
}

// NewMockTransport returns a transport without routes.
func NewMockTransport() *MockTransport {
	return &MockTransport{}
}

// templatePattern matches a path: {name} is one segment, {+name} one or more.
func templatePattern(template string) *regexp.Regexp {
	placeholders := regexp.MustCompile(`\{[^{}]+\}`)
	var pattern strings.Builder
	last := 0
	for _, found := range placeholders.FindAllStringIndex(template, -1) {
		pattern.WriteString(regexp.QuoteMeta(template[last:found[0]]))
		if strings.HasPrefix(template[found[0]:], "{+") {
			pattern.WriteString(".+")
		} else {
			pattern.WriteString("[^/]+")
		}
		last = found[1]
	}
	pattern.WriteString(regexp.QuoteMeta(template[last:]))
	return regexp.MustCompile("^" + pattern.String() + "$")
}

// Route registers a route; predicate nil answers every matching request.
func (t *MockTransport) Route(method, template string, predicate func(Request) bool) *MockRoute {
	t.mutex.Lock()
	defer t.mutex.Unlock()
	route := &MockRoute{Method: method, Template: template, transport: t, predicate: predicate, pattern: templatePattern(template)}
	t.routes = append(t.routes, route)
	return route
}

// Calls returns every request sent.
func (t *MockTransport) Calls() []Request {
	t.mutex.Lock()
	defer t.mutex.Unlock()
	return append([]Request(nil), t.calls...)
}

func pathOf(raw string) string {
	parsed, err := url.Parse(raw)
	if err != nil {
		return raw
	}
	return parsed.EscapedPath()
}

// Send implements Transport.
func (t *MockTransport) Send(_ context.Context, request Request, _ SendOptions) (Response, error) {
	if request.Stream != nil {
		// A test reads what was sent: the mock collects a stream body, once, like a server would.
		stream, err := ClaimStream(request.Stream)
		if err != nil {
			return Response{}, err
		}
		data, err := io.ReadAll(stream)
		if err != nil {
			return Response{}, err
		}
		request = request.WithBody(data)
	}
	t.mutex.Lock()
	t.calls = append(t.calls, request)
	// Routes added later take priority, and a route with answers beats one without.
	var first, match *MockRoute
	for i := len(t.routes) - 1; i >= 0 && match == nil; i-- {
		if route := t.routes[i]; route.matches(request) {
			if first == nil {
				first = route
			}
			if len(route.answers) > 0 {
				match = route
			}
		}
	}
	t.mutex.Unlock()
	if match == nil {
		match = first
	}
	if match != nil {
		return match.answer(request)
	}
	return Response{}, fmt.Errorf("no mock for %s %s", request.Method, pathOf(request.URL))
}

func (r *MockRoute) matches(request Request) bool {
	return request.Method == r.Method && r.pattern.MatchString(pathOf(request.URL)) && (r.predicate == nil || r.predicate(request))
}

// Reply adds an answer with a raw body; answers are used in order and the last one repeats.
func (r *MockRoute) Reply(status int, body []byte, headers ...Header) *MockRoute {
	r.transport.mutex.Lock()
	defer r.transport.mutex.Unlock()
	r.answers = append(r.answers, Response{Status: status, Headers: headers, Body: body})
	return r
}

// ReplyJSON adds an answer with a JSON body.
func (r *MockRoute) ReplyJSON(status int, value any) *MockRoute {
	encoded, err := EncodeJSON(value)
	if err != nil {
		panic(err)
	}
	return r.Reply(status, encoded, Header{Name: "content-type", Value: "application/json"})
}

// ReplyError makes the call fail without a response.
func (r *MockRoute) ReplyError(err error) *MockRoute {
	r.transport.mutex.Lock()
	defer r.transport.mutex.Unlock()
	r.answers = append(r.answers, err)
	return r
}

// Calls returns the requests this route answered.
func (r *MockRoute) Calls() []Request {
	r.transport.mutex.Lock()
	defer r.transport.mutex.Unlock()
	return append([]Request(nil), r.calls...)
}

func (r *MockRoute) answer(request Request) (Response, error) {
	r.transport.mutex.Lock()
	defer r.transport.mutex.Unlock()
	r.calls = append(r.calls, request)
	if len(r.answers) == 0 {
		return Response{}, fmt.Errorf("mock for %s %s has no answer", r.Method, r.Template)
	}
	index := len(r.calls) - 1
	if index >= len(r.answers) {
		index = len(r.answers) - 1
	}
	switch answer := r.answers[index].(type) {
	case error:
		return Response{}, answer
	default:
		return answer.(Response), nil
	}
}

// @end

// @block       testing.operation_mock
// @summary     A typed mock for one operation: Returns() turns values into their wire form and checks them against the response type, Fails() and Raises() simulate errors, Calls() records requests.
// @versions    >=1.18
// @source      [1] https://pkg.go.dev/encoding/json
// @quote       [1] "SetEscapeHTML specifies whether problematic HTML characters should be escaped inside JSON quoted strings."
// @retrieved   2026-12-05
// @tests       tests/testing_test.go
// @requirement SDKL-MOCK-002

// OperationMock mocks one operation whose result is T.
type OperationMock[T any] struct {
	Name   string
	route  *MockRoute
	decode Decoder[T]
	encode func(T) any
	// reply answers Returns itself, for results that are not JSON (event streams).
	reply func(route *MockRoute, value T)
}

// NewOperationMock is used by generated mocks; decode checks values given to Returns, encode writes them (a union tag, say).
func NewOperationMock[T any](name string, route *MockRoute, decode Decoder[T], encode func(T) any) *OperationMock[T] {
	return &OperationMock[T]{Name: name, route: route, decode: decode, encode: encode}
}

// Returns answers with a success; the value is checked against the operation's response type first.
func (m *OperationMock[T]) Returns(value T) *OperationMock[T] {
	if m.reply != nil {
		m.reply(m.route, value)
		return m
	}
	if raw, ok := any(value).([]byte); ok {
		m.route.Reply(200, raw)
		return m
	}
	replyJSON(m.Name, m.route, m.decode, m.encode, value)
	return m
}

// replyJSON answers with value as JSON, after checking it against decode.
func replyJSON[T any](name string, route *MockRoute, decode Decoder[T], encode func(T) any, value T) {
	var wire any = value
	if encode != nil {
		wire = encode(value)
	}
	encoded, err := EncodeJSON(wire)
	if err != nil {
		panic(err)
	}
	if decode != nil {
		parsed, err := ParseJSON(encoded)
		if err == nil {
			_, err = decode(parsed, "$")
		}
		if err != nil {
			panic(fmt.Sprintf("%s mock: %v", name, err))
		}
	}
	route.Reply(200, encoded, Header{Name: "content-type", Value: "application/json"})
}

// NewTextMock is used by generated mocks of a text result: Returns takes the text, answered as text/plain.
func NewTextMock(name string, route *MockRoute) *OperationMock[string] {
	mock := &OperationMock[string]{Name: name, route: route}
	mock.reply = func(target *MockRoute, text string) {
		target.Reply(200, []byte(text), Header{Name: "content-type", Value: "text/plain; charset=utf-8"})
	}
	return mock
}

// NewOptionalMock is used by generated mocks of an optional result: Returns takes an Opt; an unset one answers 204 No
// Content. text answers a set one as text/plain instead of JSON (decode and encode are then nil).
func NewOptionalMock[T any](name string, route *MockRoute, decode Decoder[T], encode func(T) any, text bool) *OperationMock[Opt[T]] {
	mock := &OperationMock[Opt[T]]{Name: name, route: route}
	mock.reply = func(target *MockRoute, value Opt[T]) {
		switch {
		case !value.Set:
			target.Reply(204, nil)
		case text:
			target.Reply(200, []byte(fmt.Sprint(value.Value)), Header{Name: "content-type", Value: "text/plain; charset=utf-8"})
		default:
			replyJSON(name, target, decode, encode, value.Value)
		}
	}
	return mock
}

// NewEventsMock is used by generated mocks of an event stream: Returns takes the events to send; decode checks each
// event's data and encode writes it as JSON (both nil for text data).
func NewEventsMock[T any](name string, route *MockRoute, decode Decoder[T], encode func(T) any) *OperationMock[[]ServerSentEvent[T]] {
	mock := &OperationMock[[]ServerSentEvent[T]]{Name: name, route: route}
	mock.reply = func(target *MockRoute, events []ServerSentEvent[T]) {
		if decode != nil {
			for _, event := range events {
				encoded, err := EncodeJSON(encode(event.Data))
				if err == nil {
					var parsed any
					if parsed, err = ParseJSON(encoded); err == nil {
						_, err = decode(parsed, "$")
					}
				}
				if err != nil {
					panic(fmt.Sprintf("%s mock: %v", name, err))
				}
			}
		}
		body, err := EncodeEvents(events, encode)
		if err != nil {
			panic(err)
		}
		target.Reply(200, body, Header{Name: "content-type", Value: "text/event-stream"})
	}
	return mock
}

// ReturnsNothing answers with an empty success, for operations without a result.
func (m *OperationMock[T]) ReturnsNothing() *OperationMock[T] {
	m.route.Reply(200, nil)
	return m
}

// Fails answers with an HTTP error status and an optional JSON body.
func (m *OperationMock[T]) Fails(status int, body ...any) *OperationMock[T] {
	if len(body) == 0 {
		m.route.Reply(status, nil)
	} else {
		m.route.ReplyJSON(status, body[0])
	}
	return m
}

// Raises makes the call fail without a response, e.g. a network error or a timeout.
func (m *OperationMock[T]) Raises(err error) *OperationMock[T] {
	m.route.ReplyError(err)
	return m
}

// Then reads naturally between answers: mock.GetPayment.Fails(503).Then().Returns(value).
func (m *OperationMock[T]) Then() *OperationMock[T] {
	return m
}

// When is a mock for the same operation that only answers requests matching predicate.
func (m *OperationMock[T]) When(predicate func(Request) bool) *OperationMock[T] {
	narrowed := NewOperationMock(m.Name, m.route.transport.Route(m.route.Method, m.route.Template, predicate), m.decode, m.encode)
	narrowed.reply = m.reply
	return narrowed
}

// Calls returns the requests this operation received.
func (m *OperationMock[T]) Calls() []Request {
	return m.route.Calls()
}

// ErrNoResponse is a ready-made transport failure for Raises.
var ErrNoResponse = &TransportError{Reason: "network", Cause: errors.New("no response")}

// @end

// @block       testing.fake_clock
// @summary     A clock for tests that moves only when slept or advanced, so retries and expiries run instantly.
// @versions    >=1.18
// @source      [1] https://pkg.go.dev/time
// @quote       [1] "Sleep pauses the current goroutine for at least the duration d."
// @retrieved   2026-12-05
// @tests       tests/testing_test.go
// @requirement SDKL-MOCK-002

// FakeClock moves only when slept or advanced. Safe for concurrent use.
type FakeClock struct {
	mutex sync.Mutex
	now   int64
}

// NewFakeClock starts at start milliseconds.
func NewFakeClock(start int64) *FakeClock {
	return &FakeClock{now: start}
}

// Now implements Clock.
func (c *FakeClock) Now() int64 {
	c.mutex.Lock()
	defer c.mutex.Unlock()
	return c.now
}

// Sleep implements Clock: time moves on at once.
func (c *FakeClock) Sleep(ms int64) {
	c.Advance(ms)
}

// SleepContext implements ContextClock: time moves on at once unless the context is already done.
func (c *FakeClock) SleepContext(ctx context.Context, ms int64) error {
	if ctx != nil {
		if err := ctx.Err(); err != nil {
			return err
		}
	}
	c.Advance(ms)
	return nil
}

// Advance moves the clock on.
func (c *FakeClock) Advance(ms int64) {
	c.mutex.Lock()
	defer c.mutex.Unlock()
	c.now += ms
}

// RecordedEvent is one event a mock client recorded.
type RecordedEvent struct {
	Name   string
	Fields map[string]any
}

// @end
