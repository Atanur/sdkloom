// @requirement SDKL-HTTP-004
package sdkruntime

import (
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func server(t *testing.T) *httptest.Server {
	t.Helper()
	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		switch r.URL.Path {
		case "/slow":
			time.Sleep(500 * time.Millisecond)
		case "/missing":
			w.WriteHeader(404)
			_, _ = w.Write([]byte(`{"message":"no"}`))
			return
		case "/redirect":
			http.Redirect(w, r, "/elsewhere", http.StatusFound)
			return
		}
		w.Header().Set("x-echo", r.Header.Get("x-test"))
		w.Header().Set("x-method", r.Method)
		w.Header().Set("x-length", r.Header.Get("content-length"))
		w.WriteHeader(201)
		_, _ = w.Write(append([]byte("got:"), body...))
	})
	s := httptest.NewServer(handler)
	t.Cleanup(s.Close)
	return s
}

func TestSendsMethodHeadersAndBody(t *testing.T) {
	s := server(t)
	transport, _ := NewHTTPTransport("", nil)

	response, err := transport.Send(context.Background(), NewRequest("PATCH", s.URL+"/echo").WithHeader("x-test", "1").WithBody([]byte("hi")), SendOptions{})

	if err != nil || response.Status != 201 || *response.Header("x-echo") != "1" || *response.Header("X-Method") != "PATCH" || response.Text() != "got:hi" {
		t.Fatalf("%v %v", response, err)
	}
}

func TestAnErrorStatusOrARedirectIsAResponseNotAFailure(t *testing.T) {
	s := server(t)
	transport, _ := NewHTTPTransport("", nil)

	missing, err := transport.Send(context.Background(), NewRequest("GET", s.URL+"/missing"), SendOptions{})
	if err != nil || missing.Status != 404 || missing.Text() != `{"message":"no"}` {
		t.Fatalf("%v %v", missing, err)
	}
	redirect, err := transport.Send(context.Background(), NewRequest("GET", s.URL+"/redirect"), SendOptions{})
	if err != nil || redirect.Status != 302 {
		t.Fatalf("redirects are not followed: %v %v", redirect, err)
	}
}

func TestReportsTimeoutsAndNetworkFailures(t *testing.T) {
	s := server(t)
	transport, _ := NewHTTPTransport("", nil)

	_, err := transport.Send(context.Background(), NewRequest("GET", s.URL+"/slow"), SendOptions{TimeoutMs: Some[int64](50)})
	var failure *TransportError
	if !errors.As(err, &failure) || failure.Reason != "timeout" || failure.Error() != "TransportError: request failed: timeout" {
		t.Fatalf("got %v", err)
	}
	listener, _ := net.Listen("tcp", "127.0.0.1:0")
	address := listener.Addr().String()
	_ = listener.Close()
	_, err = transport.Send(context.Background(), NewRequest("GET", "http://"+address+"/"), SendOptions{})
	if !errors.As(err, &failure) || failure.Reason != "network" {
		t.Fatalf("got %v", err)
	}
}

func TestRoutesRequestsThroughAProxy(t *testing.T) {
	s := server(t)
	transport, err := NewHTTPTransport(s.URL, nil)
	if err != nil {
		t.Fatal(err)
	}

	response, err := transport.Send(context.Background(), NewRequest("GET", "http://api.example.invalid/proxied"), SendOptions{})

	if err != nil || response.Status != 201 {
		t.Fatalf("%v %v", response, err)
	}
}

func TestStreamHandsOverASuccessfulBodyAsItArrivesPastTheTimeout(t *testing.T) {
	release := make(chan struct{})
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/missing" {
			w.WriteHeader(404)
			_, _ = w.Write([]byte(`{"message":"no"}`))
			return
		}
		w.Header().Set("content-type", "text/event-stream")
		_, _ = w.Write([]byte("data: one\n\n"))
		w.(http.Flusher).Flush()
		<-release
		_, _ = w.Write([]byte("data: two\n\n"))
	}))
	t.Cleanup(s.Close)
	transport, _ := NewHTTPTransport("", nil)

	response, err := transport.Send(context.Background(), NewRequest("GET", s.URL+"/events"), SendOptions{TimeoutMs: Some[int64](50), Stream: true})
	if err != nil {
		t.Fatal(err)
	}
	events := NewEventStream[string](response, nil)
	defer events.Close()
	if !events.Next() || events.Event().Data != "one" {
		t.Fatalf("first event: %v %v", events.Event(), events.Err())
	}
	time.Sleep(80 * time.Millisecond)
	close(release)
	if !events.Next() || events.Event().Data != "two" || events.Next() || events.Err() != nil {
		t.Fatalf("second event: %v %v", events.Event(), events.Err())
	}
	missing, err := transport.Send(context.Background(), NewRequest("GET", s.URL+"/missing"), SendOptions{Stream: true})
	if err != nil || missing.Status != 404 || missing.Stream != nil || missing.Text() != `{"message":"no"}` {
		t.Fatalf("error body: %v %v", missing, err)
	}
}
