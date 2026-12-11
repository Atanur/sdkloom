// @requirement SDKL-HTTP-014
// @requirement SDKL-LIFE-001
package sdkruntime

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"testing"
)

// redirecting answers each request by its URL from a table; a URL that is not in it answers 200.
func redirecting(table map[string]scriptedStep) (*scriptedTransport, TransportFunc) {
	recorded := &scriptedTransport{}
	return recorded, func(_ context.Context, request Request, options SendOptions) (Response, error) {
		recorded.mutex.Lock()
		recorded.sent = append(recorded.sent, request)
		recorded.mutex.Unlock()
		if step, ok := table[request.URL]; ok {
			return step.response, step.err
		}
		return Response{Status: 200, Body: []byte(`{}`)}, nil
	}
}

func to(status int, location string) scriptedStep {
	return answer(status, Header{"Location", location})
}

func callFrom(transport Transport, url string, spec OperationSpec, max Opt[int], opts ...CallOption) (Response, error) {
	runtime := &Runtime{BaseURL: url, Transport: transport, Clock: NewFakeClock(0), MaxRedirects: max}
	return Call(context.Background(), runtime, spec, Args{Body: map[string]any{"name": "w"}}, opts...)
}

var (
	listItems = OperationSpec{Name: "listItems", Method: "GET", Path: "/a", Result: KindJSON}
	postItems = OperationSpec{Name: "postItems", Method: "POST", Path: "/a", Body: KindJSON, Result: KindJSON}
)

func methodsAndURLs(requests []Request) []string {
	found := make([]string, len(requests))
	for i, request := range requests {
		found[i] = request.Method + " " + request.URL
	}
	return found
}

func TestASameOriginRedirectIsFollowedAgainstTheRequestURL(t *testing.T) {
	recorded, transport := redirecting(map[string]scriptedStep{
		"https://api.test/a":     to(302, "/b?x=1"),
		"https://api.test/b?x=1": to(301, "c"),
	})

	response, err := callFrom(transport, "https://api.test", listItems, Opt[int]{}, WithHeader("Authorization", "Bearer s"))

	if err != nil || response.Status != 200 {
		t.Fatalf("%v %v", response, err)
	}
	if want := []string{"GET https://api.test/a", "GET https://api.test/b?x=1", "GET https://api.test/c"}; !reflect.DeepEqual(methodsAndURLs(recorded.sent), want) {
		t.Fatalf("%v", methodsAndURLs(recorded.sent))
	}
	if auth := recorded.sent[2].Header("authorization"); auth == nil || *auth != "Bearer s" {
		t.Fatalf("same origin keeps Authorization: %v", auth)
	}
}

func TestA303AndAPostAnswered301Or302BecomeABodylessGet(t *testing.T) {
	for _, status := range []int{301, 302, 303} {
		recorded, transport := redirecting(map[string]scriptedStep{"https://api.test/a": to(status, "/b")})

		_, err := callFrom(transport, "https://api.test", postItems, Opt[int]{})

		next := recorded.sent[1]
		if err != nil || next.Method != "GET" || next.Body != nil || next.Header("content-type") != nil || next.Header("Content-Length") != nil {
			t.Fatalf("%d: %v %v", status, err, next)
		}
	}
	recorded, transport := redirecting(map[string]scriptedStep{"https://api.test/a": to(302, "/b")})
	_, _ = callFrom(transport, "https://api.test", listItems, Opt[int]{})
	if recorded.sent[1].Method != "GET" {
		t.Fatal("a GET stays a GET")
	}
	head := OperationSpec{Name: "headItems", Method: "HEAD", Path: "/a"}
	recorded, transport = redirecting(map[string]scriptedStep{"https://api.test/a": to(302, "/b")})
	_, _ = callFrom(transport, "https://api.test", head, Opt[int]{})
	if recorded.sent[1].Method != "HEAD" {
		t.Fatalf("a 302 keeps HEAD: %v", recorded.sent[1].Method)
	}
}

func TestA307And308KeepTheMethodAndTheBody(t *testing.T) {
	for _, status := range []int{307, 308} {
		recorded, transport := redirecting(map[string]scriptedStep{"https://api.test/a": to(status, "/b")})

		_, err := callFrom(transport, "https://api.test", postItems, Opt[int]{})

		next := recorded.sent[1]
		if err != nil || next.Method != "POST" || string(next.Body) != `{"name":"w"}` || next.Header("content-type") == nil {
			t.Fatalf("%d: %v %v", status, err, next)
		}
	}
}

func TestAnotherOriginDropsCredentialsForGood(t *testing.T) {
	recorded, transport := redirecting(map[string]scriptedStep{
		"https://api.test/a":   to(307, "https://other.test/b"),
		"https://other.test/b": to(307, "https://api.test/c"),
	})

	_, err := callFrom(transport, "https://api.test", postItems, Opt[int]{},
		WithHeader("Authorization", "Bearer s"), WithHeader("COOKIE", "a=b"), WithHeader("Proxy-Authorization", "Basic x"), WithHeader("X-Keep", "1"))

	if err != nil || len(recorded.sent) != 3 {
		t.Fatalf("%v sent %d", err, len(recorded.sent))
	}
	if sensitive := recorded.sent[0]; sensitive.Header("authorization") == nil || sensitive.Header("cookie") == nil || sensitive.Header("proxy-authorization") == nil {
		t.Fatal("the first request has its credentials")
	}
	for _, hop := range recorded.sent[1:] {
		if hop.Header("Authorization") != nil || hop.Header("Cookie") != nil || hop.Header("Proxy-Authorization") != nil {
			t.Fatalf("%s kept credentials: %v", hop.URL, hop)
		}
		if keep := hop.Header("x-keep"); keep == nil || *keep != "1" {
			t.Fatalf("%s lost another header", hop.URL)
		}
	}
}

func TestTheOriginIsSchemeHostAndPortCaseInsensitiveWithDefaultPorts(t *testing.T) {
	cases := map[string]bool{
		"HTTPS://API.TEST:443/b":  true,
		"https://api.test/b":      true,
		"https://api.test:8443/b": false,
		"https://www.api.test/b":  false,
	}
	for location, same := range cases {
		recorded, transport := redirecting(map[string]scriptedStep{"https://api.test/a": to(307, location)})

		_, _ = callFrom(transport, "https://api.test", listItems, Opt[int]{}, WithHeader("Authorization", "Bearer s"))

		if kept := recorded.sent[1].Header("authorization") != nil; kept != same {
			t.Errorf("%s: credentials kept %v", location, kept)
		}
	}
}

func TestAnHTTPSRequestIsNeverRedirectedToHTTP(t *testing.T) {
	recorded, transport := redirecting(map[string]scriptedStep{"https://api.test/a": to(302, "http://api.test/b")})

	_, err := callFrom(transport, "https://api.test", listItems, Opt[int]{})

	var api *APIError
	if !errors.As(err, &api) || api.Status != 302 || len(recorded.sent) != 1 {
		t.Fatalf("%v sent %d", err, len(recorded.sent))
	}
	upgraded, transport := redirecting(map[string]scriptedStep{"http://api.test/a": to(302, "https://api.test/b")})
	_, err = callFrom(transport, "http://api.test", listItems, Opt[int]{})
	if err != nil || len(upgraded.sent) != 2 {
		t.Fatalf("http to https is followed: %v", err)
	}
}

func TestTheRedirectLimitEndsWithTheRedirectAsTheResponse(t *testing.T) {
	loop := map[string]scriptedStep{"https://api.test/a": to(302, "/a")}
	for limit, want := range map[Opt[int]]int{{}: 6, Some(0): 1, Some(2): 3} {
		recorded, transport := redirecting(loop)

		_, err := callFrom(transport, "https://api.test", listItems, limit)

		var api *APIError
		if !errors.As(err, &api) || api.Status != 302 || len(recorded.sent) != want {
			t.Errorf("limit %v: %v sent %d, want %d", limit, err, len(recorded.sent), want)
		}
	}
}

func TestARedirectThatCannotBeFollowedIsTheResponse(t *testing.T) {
	for name, step := range map[string]scriptedStep{
		"no Location":      answer(302),
		"empty Location":   to(302, " "),
		"another scheme":   to(302, "ftp://api.test/b"),
		"unreadable":       to(302, "http://[::1"),
		"not a redirect":   to(304, "/b"),
		"300 is not taken": to(300, "/b"),
	} {
		recorded, transport := redirecting(map[string]scriptedStep{"https://api.test/a": step})

		_, err := callFrom(transport, "https://api.test", listItems, Opt[int]{})

		if err == nil || len(recorded.sent) != 1 {
			t.Errorf("%s: %v sent %d", name, err, len(recorded.sent))
		}
	}
}

func TestRedirectsHappenInsideOneAttemptAndARetryStartsAgainFromTheOriginalRequest(t *testing.T) {
	recorded := &scriptedTransport{}
	calls := 0
	transport := TransportFunc(func(_ context.Context, request Request, _ SendOptions) (Response, error) {
		calls++
		recorded.sent = append(recorded.sent, request)
		switch calls {
		case 1:
			return to(302, "/b").response, nil
		case 2:
			return answer(503).response, nil
		}
		return answer(200).response, nil
	})
	runtime := &Runtime{BaseURL: "https://api.test", Transport: transport, Clock: NewFakeClock(0), Retry: noJitter(1, 1)}
	var attempts []any
	runtime.Listeners = []EventListener{func(name string, fields map[string]any) {
		if name == RequestRetry || name == RequestEnd {
			attempts = append(attempts, name, fields["attempt"])
		}
	}}

	_, err := Call(context.Background(), runtime, listItems, Args{})

	if want := []string{"GET https://api.test/a", "GET https://api.test/b", "GET https://api.test/a"}; err != nil || !reflect.DeepEqual(methodsAndURLs(recorded.sent), want) {
		t.Fatalf("%v %v", err, methodsAndURLs(recorded.sent))
	}
	if !reflect.DeepEqual(attempts, []any{RequestRetry, 2, RequestEnd, 2}) {
		t.Fatalf("events %v", attempts)
	}
}

func TestTheDefaultTransportDoesNotFollowButTheClientDoes(t *testing.T) {
	var seen []string
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		seen = append(seen, r.Method+" "+r.URL.RequestURI()+" "+string(body))
		if r.URL.Path == "/a" {
			http.Redirect(w, r, "/b", http.StatusSeeOther)
			return
		}
		w.WriteHeader(200)
		_, _ = w.Write([]byte(`{}`))
	}))
	t.Cleanup(s.Close)
	transport, _ := NewHTTPTransport("", nil)
	defer transport.Close()
	raw, err := transport.Send(context.Background(), NewRequest("GET", s.URL+"/a"), SendOptions{})
	if err != nil || raw.Status != 303 {
		t.Fatalf("the transport returns the 303: %v %v", raw, err)
	}
	seen = nil

	response, err := callFrom(transport, s.URL, postItems, Opt[int]{})

	if err != nil || response.Status != 200 || !reflect.DeepEqual(seen, []string{`POST /a {"name":"w"}`, "GET /b "}) {
		t.Fatalf("%v %v %v", response, err, seen)
	}
}
