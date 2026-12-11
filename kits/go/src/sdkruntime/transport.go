// sdkloom Go kit: the transport that sends requests.
package sdkruntime

import (
	"bytes"
	"context"
	"crypto/tls"
	"errors"
	"io"
	"net"
	"net/http"
	"net/url"
	"sync/atomic"
	"time"
)

// @block       transport.nethttp
// @summary     The default transport, built on net/http with timeouts, an optional proxy (the environment's otherwise) and an optional TLS configuration. Redirects are not followed (the client does); a cancelled context is a "cancelled" TransportError, never "network"; Close drops the idle connections. Non-2xx responses are returned, not errors. A stream request body is sent as it is read (chunked when its length is unknown), and a successful body is handed over as it arrives when the caller asks for a stream (event streams and stream results); neither is collected in memory.
// @versions    >=1.18
// @source      [1] https://pkg.go.dev/net/http
// @quote       [1] "Clients and Transports are safe for concurrent use by multiple goroutines and for efficiency should only be created once and re-used."
// @source      [2] https://pkg.go.dev/net/http
// @quote       [2] "If returned, the next request is not sent and the most recent response is returned with its body unclosed."
// @source      [3] https://pkg.go.dev/net/http
// @quote       [3] "ProxyFromEnvironment returns the URL of the proxy to use for a given request, as indicated by the environment variables HTTP_PROXY, HTTPS_PROXY and NO_PROXY (or the lowercase versions thereof)."
// @source      [4] https://pkg.go.dev/net/http
// @quote       [4] "The value -1 indicates that the length is unknown."
// @retrieved   2026-12-11
// @tests       tests/transport_test.go
// @tests       tests/stream_test.go
// @tests       tests/retry_test.go
// @requirement SDKL-HTTP-004
// @requirement SDKL-HTTP-014
// @requirement SDKL-HTTP-015
// @requirement SDKL-HTTP-016
// @requirement SDKL-LIFE-001
// @requirement SDKL-LIFE-002

// SendOptions change how one request is sent.
type SendOptions struct {
	// TimeoutMs bounds the whole exchange; for a stream, only the wait for the response headers.
	TimeoutMs Opt[int64]
	// Stream hands a successful response's body over as it arrives, in Response.Stream (event streams, stream results).
	Stream bool
}

// Transport sends one request and returns its response, whatever the status; it fails only without a response.
type Transport interface {
	Send(ctx context.Context, request Request, options SendOptions) (Response, error)
}

// TransportFunc adapts a function to Transport.
type TransportFunc func(ctx context.Context, request Request, options SendOptions) (Response, error)

// Send calls f.
func (f TransportFunc) Send(ctx context.Context, request Request, options SendOptions) (Response, error) {
	return f(ctx, request, options)
}

// HTTPTransport sends requests with net/http. It never follows redirects: the client does (see FollowRedirects).
type HTTPTransport struct {
	client *http.Client
}

// Close closes the idle keep-alive connections the transport holds; it can still be used afterwards.
func (t *HTTPTransport) Close() error {
	t.client.CloseIdleConnections()
	return nil
}

// NewHTTPTransport returns a transport; proxy "" uses HTTP_PROXY and friends, tlsConfig nil uses Go's defaults.
func NewHTTPTransport(proxy string, tlsConfig *tls.Config) (*HTTPTransport, error) {
	base := http.DefaultTransport.(*http.Transport).Clone()
	if proxy != "" {
		parsed, err := url.Parse(proxy)
		if err != nil {
			return nil, err
		}
		base.Proxy = http.ProxyURL(parsed)
	}
	if tlsConfig != nil {
		base.TLSClientConfig = tlsConfig
	}
	client := &http.Client{
		Transport: base,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
	return &HTTPTransport{client: client}, nil
}

// Send implements Transport.
func (t *HTTPTransport) Send(ctx context.Context, request Request, options SendOptions) (Response, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	ctx, cancel := context.WithCancel(ctx)
	// A timer instead of a context deadline: for a stream it stops once the headers are in.
	var timer *time.Timer
	var timedOut int32
	if timeout, ok := options.TimeoutMs.Get(); ok {
		timer = time.AfterFunc(time.Duration(timeout)*time.Millisecond, func() {
			atomic.StoreInt32(&timedOut, 1)
			cancel()
		})
	}
	streaming := false
	defer func() {
		if !streaming {
			if timer != nil {
				timer.Stop()
			}
			cancel()
		}
	}()
	fail := func(err error) error {
		if atomic.LoadInt32(&timedOut) == 1 {
			return &TransportError{Reason: ReasonTimeout, Cause: err}
		}
		return &TransportError{Reason: reason(ctx, err), Cause: err}
	}
	var body io.Reader
	if request.Stream != nil {
		// Sent as it is read: a reader of unknown length goes out chunked, never collected in memory.
		stream, err := ClaimStream(request.Stream)
		if err != nil {
			return Response{}, err
		}
		body = stream
	} else if request.Body != nil {
		body = bytes.NewReader(request.Body)
	}
	raw, err := http.NewRequestWithContext(ctx, request.Method, request.URL, body)
	if err != nil {
		return Response{}, &TransportError{Reason: ReasonNetwork, Cause: err}
	}
	for _, header := range request.Headers {
		raw.Header.Add(header.Name, header.Value)
	}
	response, err := t.client.Do(raw)
	if err != nil {
		return Response{}, fail(err)
	}
	headers := make([]Header, 0, len(response.Header))
	for name, values := range response.Header {
		for _, value := range values {
			headers = append(headers, Header{Name: name, Value: value})
		}
	}
	if options.Stream && response.StatusCode >= 200 && response.StatusCode <= 299 && (timer == nil || timer.Stop()) {
		streaming = true
		return Response{Status: response.StatusCode, Headers: headers, Body: []byte{}, Stream: &streamBody{body: response.Body, cancel: cancel, ctx: ctx}}, nil
	}
	defer response.Body.Close()
	data, err := io.ReadAll(response.Body)
	if err != nil {
		return Response{}, fail(err)
	}
	return Response{Status: response.StatusCode, Headers: headers, Body: data}, nil
}

// streamBody is a streamed response body: read errors become TransportErrors and Close ends the request.
type streamBody struct {
	body   io.ReadCloser
	cancel context.CancelFunc
	ctx    context.Context
}

func (s *streamBody) Read(buffer []byte) (int, error) {
	count, err := s.body.Read(buffer)
	if err != nil && err != io.EOF {
		return count, &TransportError{Reason: reason(s.ctx, err), Cause: err}
	}
	return count, err
}

// Close ends the request and closes the body; closing twice is harmless.
func (s *streamBody) Close() error {
	s.cancel()
	return s.body.Close()
}

// reason names why a request failed: the caller's deadline or a network timeout is "timeout", the caller's cancellation
// is "cancelled" and anything else "network".
func reason(ctx context.Context, err error) string {
	var netError net.Error
	if errors.Is(ctx.Err(), context.DeadlineExceeded) || errors.Is(err, context.DeadlineExceeded) || (errors.As(err, &netError) && netError.Timeout()) {
		return ReasonTimeout
	}
	if errors.Is(ctx.Err(), context.Canceled) || errors.Is(err, context.Canceled) {
		return ReasonCancelled
	}
	return ReasonNetwork
}

// @end
