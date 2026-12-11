// @requirement SDKL-PIPE-001
package sdkruntime

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync"
	"testing"
)

func TestStateSetIfAbsentStoresOnlyWhenAbsentOrExpiredAndOneRacerWins(t *testing.T) {
	clock := NewFakeClock(0)
	state := NewState(clock)
	if !state.SetIfAbsent("lease", "a", 1000) || state.SetIfAbsent("lease", "b", 1000) || state.Get("lease") != "a" {
		t.Fatal("second store must lose")
	}
	clock.Advance(1000)
	if !state.SetIfAbsent("lease", "c") || state.Get("lease") != "c" {
		t.Fatal("an expired key is absent")
	}
	var group sync.WaitGroup
	var mutex sync.Mutex
	winners := 0
	for i := 0; i < 16; i++ {
		group.Add(1)
		go func() {
			defer group.Done()
			if state.SetIfAbsent("race", "x") {
				mutex.Lock()
				winners++
				mutex.Unlock()
			}
		}()
	}
	group.Wait()
	if winners != 1 {
		t.Fatalf("winners %d", winners)
	}
}

func TestStateDeleteIfRemovesOnlyTheExpectedText(t *testing.T) {
	state := NewState(NewFakeClock(0))
	state.Set("lease", "mine")
	state.DeleteIf("lease", "other")
	if state.Get("lease") != "mine" {
		t.Fatal("removed a value that is not the expected one")
	}
	state.DeleteIf("lease", "mine")
	if state.Get("lease") != nil {
		t.Fatal("kept the expected value")
	}
	state.Set("number", 1)
	state.DeleteIf("number", "1")
	if state.Get("number") != 1 {
		t.Fatal("only a string equal to expected is removed")
	}
}

func recordingMiddleware(name string, seen *[]string) MiddlewareEntry {
	return Entry(name, func(request Request, next Next, ctx Context) (Response, error) {
		*seen = append(*seen, name+"="+fmt.Sprint(ctx.Config["key"]))
		return next(request)
	}, map[string]any{"key": "k"})
}

func TestSkipLeavesOutSDKWideMiddlewareButNotOtherEntries(t *testing.T) {
	transport := NewMockTransport()
	transport.Route("GET", "/v1/items/{id}", nil).Reply(204, nil)
	var seen []string
	runtime := runtimeWith(transport, recordingMiddleware("auth", &seen), recordingMiddleware("retry", &seen))
	runtime.Registry = map[string]MiddlewareEntry{"extra": recordingMiddleware("extra", &seen)}
	runtime.UserMiddleware = []MiddlewareEntry{recordingMiddleware("user", &seen)}
	spec := OperationSpec{Name: "getItem", Method: "GET", Path: "/v1/items/{id}", Use: []string{"extra"}, Skip: []string{"auth"}}

	if _, err := Call(context.Background(), runtime, spec, Args{Path: map[string]any{"id": "1"}}); err != nil {
		t.Fatal(err)
	}
	if got := strings.Join(seen, " "); got != "retry=k extra=k user=k" {
		t.Fatalf("ran %s", got)
	}
}

func credentialRuntime(transport *MockTransport, config map[string]any, seen *[]string) *Runtime {
	return runtimeWith(transport, Entry("auth", func(request Request, next Next, ctx Context) (Response, error) {
		*seen = append(*seen, fmt.Sprint(ctx.Config["apiKey"]))
		return next(request.WithHeader("authorization", "Bearer "+fmt.Sprint(ctx.Config["apiKey"])))
	}, config))
}

func TestCredentialIsCalledBeforeEveryRequestAndMiddlewareGetsText(t *testing.T) {
	transport := NewMockTransport()
	transport.Route("GET", "/v1/items/{id}", nil).Reply(204, nil)
	count := 0
	credential := Credential(func(context.Context) (string, error) {
		count++
		return fmt.Sprintf("token-%d", count), nil
	})
	var seen []string
	runtime := credentialRuntime(transport, map[string]any{"apiKey": credential, "plain": "x"}, &seen)

	for i := 0; i < 2; i++ {
		if _, err := Call(context.Background(), runtime, getItem, Args{Path: map[string]any{"id": "1"}}); err != nil {
			t.Fatal(err)
		}
	}
	if strings.Join(seen, " ") != "token-1 token-2" {
		t.Fatalf("saw %v", seen)
	}
	if got := transport.Calls()[1].Header("authorization"); got == nil || *got != "Bearer token-2" {
		t.Fatalf("sent %v", got)
	}
}

func TestStaticAndNilCredentialsGiveText(t *testing.T) {
	transport := NewMockTransport()
	transport.Route("GET", "/v1/items/{id}", nil).Reply(204, nil)
	var seen []string
	for _, value := range []any{StaticCredential("fixed"), Credential(nil)} {
		runtime := credentialRuntime(transport, map[string]any{"apiKey": value}, &seen)
		if _, err := Call(context.Background(), runtime, getItem, Args{Path: map[string]any{"id": "1"}}); err != nil {
			t.Fatal(err)
		}
	}
	if len(seen) != 2 || seen[0] != "fixed" || seen[1] != "" {
		t.Fatalf("saw %q", seen)
	}
}

func TestCredentialFailureNamesMiddlewareAndFieldNotTheSecret(t *testing.T) {
	transport := NewMockTransport()
	transport.Route("GET", "/v1/items/{id}", nil).Reply(204, nil)
	cause := errors.New("vault is down")
	var seen []string
	runtime := credentialRuntime(transport, map[string]any{"apiKey": Credential(func(context.Context) (string, error) { return "SECRET_VALUE", cause })}, &seen)

	_, err := Call(context.Background(), runtime, getItem, Args{Path: map[string]any{"id": "1"}})

	var failure *CredentialError
	if !errors.As(err, &failure) || failure.Middleware != "auth" || failure.Field != "apiKey" || !errors.Is(err, cause) {
		t.Fatalf("error %v", err)
	}
	if strings.Contains(err.Error(), "SECRET_VALUE") || !strings.Contains(err.Error(), "auth") || !strings.Contains(err.Error(), "apiKey") {
		t.Fatalf("message %q", err.Error())
	}
	if len(seen) != 0 || len(transport.Calls()) != 0 {
		t.Fatal("the middleware ran or the request was sent")
	}
}
