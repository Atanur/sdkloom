// sdkloom Go kit: the capabilities a middleware receives as ctx.
package sdkruntime

import (
	"context"
	"sync"
	"time"
)

// @block       context.create
// @summary     The capabilities a middleware gets through ctx: a clock, goroutine-safe per-client state with expiry, and events whose listeners can never break a call.
// @versions    >=1.18
// @source      [1] https://pkg.go.dev/time
// @quote       [1] "Sleep pauses the current goroutine for at least the duration d."
// @source      [2] https://pkg.go.dev/sync
// @quote       [2] "A Mutex is a mutual exclusion lock."
// @source      [3] https://pkg.go.dev/context
// @quote       [3] "Package context defines the Context type, which carries deadlines, cancellation signals, and other request-scoped values across API boundaries and between processes."
// @retrieved   2026-12-05
// @tests       tests/client_test.go
// @requirement SDKL-PIPE-002

// Clock gives the time in milliseconds and waits; tests use FakeClock.
type Clock interface {
	Now() int64
	Sleep(ms int64)
}

type systemClock struct {
	start time.Time
}

// SystemClock measures milliseconds on the monotonic clock.
func SystemClock() Clock {
	return systemClock{start: time.Now()}
}

func (c systemClock) Now() int64 {
	return time.Since(c.start).Milliseconds()
}

func (c systemClock) Sleep(ms int64) {
	time.Sleep(time.Duration(ms) * time.Millisecond)
}

type stateEntry struct {
	value     any
	expiresAt int64
	expires   bool
}

// State is per-client storage shared by all calls, e.g. for a cached token. Safe for concurrent use.
type State struct {
	clock   Clock
	mutex   sync.Mutex
	entries map[string]stateEntry
}

// NewState returns empty state that measures expiry with clock.
func NewState(clock Clock) *State {
	return &State{clock: clock, entries: map[string]stateEntry{}}
}

// live returns the entry's value, dropping it when expired; the caller holds the mutex.
func (s *State) live(key string) (any, bool) {
	entry, ok := s.entries[key]
	if !ok {
		return nil, false
	}
	if entry.expires && s.clock.Now() >= entry.expiresAt {
		delete(s.entries, key)
		return nil, false
	}
	return entry.value, true
}

func (s *State) store(key string, value any, ttlMs []int64) {
	entry := stateEntry{value: value}
	if len(ttlMs) > 0 {
		entry.expires, entry.expiresAt = true, s.clock.Now()+ttlMs[0]
	}
	s.entries[key] = entry
}

// Get returns the value, or nil when it is absent or expired.
func (s *State) Get(key string) any {
	s.mutex.Lock()
	defer s.mutex.Unlock()
	value, _ := s.live(key)
	return value
}

// Set stores a value, optionally for ttlMs milliseconds.
func (s *State) Set(key string, value any, ttlMs ...int64) {
	s.mutex.Lock()
	defer s.mutex.Unlock()
	s.store(key, value, ttlMs)
}

// SetIfAbsent stores the value only when the key is absent or expired, atomically; it reports whether it stored it.
func (s *State) SetIfAbsent(key string, value any, ttlMs ...int64) bool {
	s.mutex.Lock()
	defer s.mutex.Unlock()
	if current, _ := s.live(key); current != nil {
		return false
	}
	s.store(key, value, ttlMs)
	return true
}

// Delete removes a value.
func (s *State) Delete(key string) {
	s.mutex.Lock()
	defer s.mutex.Unlock()
	delete(s.entries, key)
}

// DeleteIf removes the value only when it is still the text expected, atomically.
func (s *State) DeleteIf(key string, expected string) {
	s.mutex.Lock()
	defer s.mutex.Unlock()
	if current, _ := s.live(key); current == any(expected) {
		delete(s.entries, key)
	}
}

// EventListener receives every event a middleware emits.
type EventListener func(name string, fields map[string]any)

// ListenerError is the event that reports a listener that panicked; it is never delivered to that listener.
const ListenerError = "sdkloom.listener_error"

// Emitter delivers events to listeners; a listener that panics is reported, never propagated.
func Emitter(listeners []EventListener) func(name string, fields map[string]any) {
	var deliver func(name string, fields map[string]any, skip int)
	deliver = func(name string, fields map[string]any, skip int) {
		type failure struct {
			index   int
			message string
		}
		var failures []failure
		for index, listener := range listeners {
			if index == skip {
				continue
			}
			if message, failed := safely(listener, name, fields); failed {
				failures = append(failures, failure{index, message})
			}
		}
		if name == ListenerError {
			return
		}
		for _, failed := range failures {
			deliver(ListenerError, map[string]any{"event": name, "error": failed.message}, failed.index)
		}
	}
	return func(name string, fields map[string]any) {
		deliver(name, fields, -1)
	}
}

func safely(listener EventListener, name string, fields map[string]any) (message string, failed bool) {
	defer func() {
		if recovered := recover(); recovered != nil {
			message, failed = panicText(recovered), true
		}
	}()
	listener(name, fields)
	return "", false
}

func panicText(value any) string {
	if err, ok := value.(error); ok {
		return err.Error()
	}
	if text, ok := value.(string); ok {
		return text
	}
	return "panic"
}

// OperationInfo names the operation being called.
type OperationInfo struct {
	Name   string
	Method string
	Path   string
}

// SdkInfo says which generated SDK a middleware runs in, e.g. for a User-Agent such as "acme-go/1.2.0".
type SdkInfo struct {
	Name     string
	Version  string
	Language string
}

// Context is what a middleware gets as ctx.
type Context struct {
	// Go is the caller's context: deadlines and cancellation.
	Go        context.Context
	Config    map[string]any
	Operation OperationInfo
	Clock     Clock
	State     *State
	SDK       SdkInfo
	emit      func(name string, fields map[string]any)
	send      func(request Request) (Response, error)
}

// NewContext builds a ctx outside a call, e.g. to test a middleware on its own.
func NewContext(goContext context.Context, config map[string]any, operation OperationInfo, clock Clock, state *State, sdk SdkInfo, emit func(name string, fields map[string]any), send func(Request) (Response, error)) Context {
	return Context{Go: goContext, Config: config, Operation: operation, Clock: clock, State: state, SDK: sdk, emit: emit, send: send}
}

// Emit reports an event to the client's listeners.
func (c Context) Emit(name string, fields map[string]any) {
	if c.emit != nil {
		c.emit(name, fields)
	}
}

// Send sends a request through the transport, without the middleware chain (e.g. to fetch a token).
func (c Context) Send(request Request) (Response, error) {
	return c.send(request)
}

// Request returns a new request, e.g. for Send.
func (c Context) Request(method, url string) Request {
	return NewRequest(method, url)
}

// String shows the operation and hides the configuration, which holds secrets; %v, %+v and %#v use it.
func (c Context) String() string {
	return "Context{Operation: " + c.Operation.Name + ", Config: " + Redacted + "}"
}

// GoString is String for %#v.
func (c Context) GoString() string {
	return c.String()
}

// WithConfig returns a copy with a middleware's configuration.
func (c Context) WithConfig(config map[string]any) Context {
	c.Config = config
	return c
}

// @end
