// sdkloom Go kit: HTTP request and response values, URL building.
package sdkruntime

import (
	"bytes"
	"io"
	"net/url"
	"regexp"
	"strconv"
	"strings"
)

// @block       http.request
// @summary     An immutable HTTP request whose header names are matched case-insensitively.
// @versions    >=1.18
// @source      [1] https://www.rfc-editor.org/rfc/rfc9110#section-5.1
// @quote       [1] "Field names are case-insensitive"
// @retrieved   2026-12-05
// @tests       tests/http_test.go
// @requirement SDKL-HTTP-001

// Header is one header field; a request or response keeps them in order.
type Header struct {
	Name  string
	Value string
}

// Redacted is written in place of a secret value by the String and GoString methods of this kit and of generated models.
const Redacted = "[REDACTED]"

var sensitiveHeaders = []string{"authorization", "cookie", "set-cookie", "proxy-authorization", "x-api-key"}

// IsSensitiveHeader reports whether the header carries credentials: Authorization, Cookie, Set-Cookie,
// Proxy-Authorization or X-Api-Key, in any case.
func IsSensitiveHeader(name string) bool {
	for _, sensitive := range sensitiveHeaders {
		if strings.EqualFold(name, sensitive) {
			return true
		}
	}
	return false
}

func (h Header) shown() string {
	if IsSensitiveHeader(h.Name) {
		return Redacted
	}
	return h.Value
}

// String shows the header with the value of a credential header replaced by [REDACTED]; %v and %+v use it.
func (h Header) String() string {
	return h.Name + ": " + h.shown()
}

// GoString is String for %#v.
func (h Header) GoString() string {
	return "sdkruntime.Header{Name: " + strconv.Quote(h.Name) + ", Value: " + strconv.Quote(h.shown()) + "}"
}

func headersText(headers []Header) string {
	parts := make([]string, len(headers))
	for i, header := range headers {
		parts[i] = header.String()
	}
	return "[" + strings.Join(parts, ", ") + "]"
}

// Request is an HTTP request. Its With methods return changed copies; the original never changes.
//
// Body holds a body that is in memory; Stream, when set, is a body of unknown length that the transport sends as it
// reads it (a stream operation's body), never collecting it. A stream is read once: a request whose stream was already
// sent (a retry) fails with ErrStreamConsumed instead of sending an empty body.
type Request struct {
	Method  string
	URL     string
	Headers []Header
	Body    []byte
	Stream  io.Reader
}

// NewRequest returns a request without headers or body.
func NewRequest(method, url string) Request {
	return Request{Method: method, URL: url}
}

func findHeader(headers []Header, name string) *string {
	for _, header := range headers {
		if strings.EqualFold(header.Name, name) {
			value := header.Value
			return &value
		}
	}
	return nil
}

func withoutHeader(headers []Header, name string) []Header {
	kept := make([]Header, 0, len(headers))
	for _, header := range headers {
		if !strings.EqualFold(header.Name, name) {
			kept = append(kept, header)
		}
	}
	return kept
}

// Header returns the first value of the named header, or nil when it is absent.
func (r Request) Header(name string) *string {
	return findHeader(r.Headers, name)
}

// WithHeader returns a copy with the header set, replacing any value it had.
func (r Request) WithHeader(name, value string) Request {
	r.Headers = append(withoutHeader(r.Headers, name), Header{Name: name, Value: value})
	return r
}

// WithoutHeader returns a copy without the header.
func (r Request) WithoutHeader(name string) Request {
	r.Headers = withoutHeader(r.Headers, name)
	return r
}

// WithURL returns a copy with another URL.
func (r Request) WithURL(url string) Request {
	r.URL = url
	return r
}

// WithBody returns a copy with another body; it replaces a stream.
func (r Request) WithBody(body []byte) Request {
	r.Body = append([]byte(nil), body...)
	r.Stream = nil
	return r
}

// WithStream returns a copy whose body is sent as it is read from stream, at most once; it replaces Body.
func (r Request) WithStream(stream io.Reader) Request {
	r.Body = nil
	r.Stream = OnceReader(stream)
	return r
}

// Text returns the body as text, "" without one or for a stream (reading it would consume it).
func (r Request) Text() string {
	return string(r.Body)
}

// String shows the method, URL and headers (credentials redacted) and the size of the body, never its bytes.
func (r Request) String() string {
	size := strconv.Itoa(len(r.Body)) + " bytes"
	if r.Stream != nil {
		size = "stream"
	}
	return "Request{Method: " + r.Method + ", URL: " + r.URL + ", Headers: " + headersText(r.Headers) + ", Body: " + size + "}"
}

// GoString is String for %#v.
func (r Request) GoString() string {
	return r.String()
}

// @end

// @block       http.response
// @summary     A received HTTP response whose body can be read as bytes, text or JSON any number of times, or as a stream as it arrives when the transport streamed it.
// @versions    >=1.18
// @source      [1] https://pkg.go.dev/encoding/json
// @quote       [1] "UseNumber causes the Decoder to unmarshal a number into an interface value as a Number instead of as a float64."
// @retrieved   2026-12-05
// @tests       tests/http_test.go
// @requirement SDKL-HTTP-003

// Response is a received HTTP response; Body holds all of it, except for a streamed response (an event stream or a
// stream result), whose Body is empty and whose bytes are read from Stream as they arrive. Close Stream when done.
type Response struct {
	Status  int
	Headers []Header
	Body    []byte
	Stream  io.ReadCloser
}

// BodyReader returns the body as it arrives: Stream for a streamed response, else the buffered Body.
func (r Response) BodyReader() io.ReadCloser {
	if r.Stream != nil {
		return r.Stream
	}
	return io.NopCloser(bytes.NewReader(r.Body))
}

// Header returns the first value of the named header, or nil when it is absent.
func (r Response) Header(name string) *string {
	return findHeader(r.Headers, name)
}

// Text returns the body as text.
func (r Response) Text() string {
	return string(r.Body)
}

// String shows the status and headers (credentials redacted) and the size of the body, never its bytes.
func (r Response) String() string {
	return "Response{Status: " + strconv.Itoa(r.Status) + ", Headers: " + headersText(r.Headers) + ", Body: " + strconv.Itoa(len(r.Body)) + " bytes}"
}

// GoString is String for %#v.
func (r Response) GoString() string {
	return r.String()
}

// JSON parses the body; an empty body is nil. Numbers stay exact (json.Number).
func (r Response) JSON() (any, error) {
	if len(bytes.TrimSpace(r.Body)) == 0 {
		return nil, nil
	}
	return ParseJSON(r.Body)
}

// @end

// @block       http.url
// @summary     Builds a request URL: percent-encodes path parameters like encodeURIComponent and appends query parameters in order, like the TypeScript kit. A path parameter of "." or ".." is refused with an ArgumentError: URL parsers read it as a step up the path, even percent-encoded. A {+name} placeholder (RFC 6570 reserved expansion, limited to "/") takes a value that spans segments, each encoded on its own.
// @versions    >=1.18
// @source      [1] https://www.rfc-editor.org/rfc/rfc3986#section-2.1
// @quote       [1] "A percent-encoding mechanism is used to represent a data octet in a component when that octet's corresponding character is outside the allowed set or is being used as a delimiter of, or within, the component."
// @source      [2] https://pkg.go.dev/net/url
// @quote       [2] "QueryEscape escapes the string so it can be safely placed inside a URL query."
// @source      [3] https://www.rfc-editor.org/rfc/rfc3986#section-3.3
// @quote       [3] "also known as dot-segments, are defined for relative reference within the path name hierarchy."
// @source      [4] https://www.rfc-editor.org/rfc/rfc6570#section-3.2.3
// @quote       [4] "is identical to simple string expansion except that the substituted values may also contain pct-encoded triplets and characters in the reserved set."
// @retrieved   2026-12-05
// @tests       tests/http_test.go
// @requirement SDKL-HTTP-002

// QueryParam is one query parameter; a nil Value is left out, a slice is repeated.
type QueryParam struct {
	Name  string
	Value any
}

var placeholder = regexp.MustCompile(`\{([^{}]+)\}`)

// Scalar writes a parameter value exactly like the TypeScript, Python and Java kits: true/false, 2 (not 2.0), 1e-7,
// decimals in plain notation.
func Scalar(value any) string {
	return JsStr(value)
}


// PathSegment percent-encodes like encodeURIComponent: letters, digits and - _ . ! ~ * ' ( ) stay.
func PathSegment(text string) string {
	escaped := url.QueryEscape(text)
	replacer := strings.NewReplacer("+", "%20", "%21", "!", "%27", "'", "%28", "(", "%29", ")", "%2A", "*", "%7E", "~")
	return replacer.Replace(escaped)
}

// Form encodes like application/x-www-form-urlencoded in browsers: space is "+", "~" is encoded, "*" is not.
func Form(text string) string {
	// "~" explicitly: url.QueryEscape encodes it in Go 1.18 and leaves it alone in later versions.
	return strings.NewReplacer("%2A", "*", "~", "%7E").Replace(url.QueryEscape(text))
}

// BuildURL joins base and template, fills {name} placeholders from path and appends the query.
func BuildURL(base, template string, path map[string]any, query []QueryParam) (string, error) {
	var problem error
	filled := placeholder.ReplaceAllStringFunc(template, func(match string) string {
		// {+name} (RFC 6570 reserved expansion, limited to "/"): the value may span segments, each encoded on its own.
		name := match[1 : len(match)-1]
		reserved := strings.HasPrefix(name, "+")
		name = strings.TrimPrefix(name, "+")
		value, ok := path[name]
		if !ok {
			problem = &ArgumentError{Message: "missing path parameter " + name}
			return match
		}
		segments := []string{Scalar(value)}
		if reserved {
			segments = strings.Split(segments[0], "/")
		}
		for i, text := range segments {
			// URL parsers treat "." and "..", even percent-encoded, as steps up the path: the request would reach
			// another resource.
			if text == "." || text == ".." {
				problem = &ArgumentError{Message: "path parameter " + name + ` cannot be "` + text + `": a URL would read it as a step up the path`}
			}
			segments[i] = PathSegment(text)
		}
		return strings.Join(segments, "/")
	})
	if problem != nil {
		return "", problem
	}
	var pairs []string
	for _, param := range query {
		for _, item := range queryItems(param.Value) {
			pairs = append(pairs, Form(param.Name)+"="+Form(Scalar(item)))
		}
	}
	result := strings.TrimRight(base, "/") + filled
	if len(pairs) > 0 {
		result += "?" + strings.Join(pairs, "&")
	}
	return result, nil
}

func queryItems(value any) []any {
	switch v := value.(type) {
	case nil:
		return nil
	case []any:
		return v
	case []string:
		items := make([]any, len(v))
		for i, item := range v {
			items[i] = item
		}
		return items
	case []int64:
		items := make([]any, len(v))
		for i, item := range v {
			items[i] = item
		}
		return items
	default:
		return []any{value}
	}
}

// ArgumentError is a call argument the SDK cannot send (a missing path parameter, a path parameter of "." or ".."),
// reported before any request is made.
type ArgumentError struct {
	Message string
}

func (e *ArgumentError) Error() string {
	return e.Message
}

// @end
