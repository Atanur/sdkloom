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
	"time"
)

// @block       transport.nethttp
// @summary     The default transport, built on net/http with timeouts, an optional proxy (the environment's otherwise) and an optional TLS configuration. Redirects are not followed; non-2xx responses are returned, not errors.
// @versions    >=1.18
// @source      [1] https://pkg.go.dev/net/http
// @quote       [1] "Clients and Transports are safe for concurrent use by multiple goroutines and for efficiency should only be created once and re-used."
// @source      [2] https://pkg.go.dev/net/http
// @quote       [2] "If returned, the next request is not sent and the most recent response is returned with its body unclosed."
// @source      [3] https://pkg.go.dev/net/http
// @quote       [3] "ProxyFromEnvironment returns the URL of the proxy to use for a given request, as indicated by the environment variables HTTP_PROXY, HTTPS_PROXY and NO_PROXY (or the lowercase versions thereof)."
// @retrieved   2026-12-05
// @tests       tests/transport_test.go
// @requirement SDKL-HTTP-004

// SendOptions change how one request is sent.
type SendOptions struct {
	TimeoutMs Opt[int64]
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

// HTTPTransport sends requests with net/http.
type HTTPTransport struct {
	client *http.Client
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
	if timeout, ok := options.TimeoutMs.Get(); ok {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, time.Duration(timeout)*time.Millisecond)
		defer cancel()
	}
	var body io.Reader
	if request.Body != nil {
		body = bytes.NewReader(request.Body)
	}
	raw, err := http.NewRequestWithContext(ctx, request.Method, request.URL, body)
	if err != nil {
		return Response{}, &TransportError{Reason: "network", Cause: err}
	}
	for _, header := range request.Headers {
		raw.Header.Add(header.Name, header.Value)
	}
	response, err := t.client.Do(raw)
	if err != nil {
		return Response{}, &TransportError{Reason: reason(ctx, err), Cause: err}
	}
	defer response.Body.Close()
	data, err := io.ReadAll(response.Body)
	if err != nil {
		return Response{}, &TransportError{Reason: reason(ctx, err), Cause: err}
	}
	headers := make([]Header, 0, len(response.Header))
	for name, values := range response.Header {
		for _, value := range values {
			headers = append(headers, Header{Name: name, Value: value})
		}
	}
	return Response{Status: response.StatusCode, Headers: headers, Body: data}, nil
}

func reason(ctx context.Context, err error) string {
	var netError net.Error
	if errors.Is(ctx.Err(), context.DeadlineExceeded) || (errors.As(err, &netError) && netError.Timeout()) {
		return "timeout"
	}
	return "network"
}

// @end
