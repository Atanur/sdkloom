// @requirement SDKL-HTTP-014
package sdkruntime

import (
	"context"
	"errors"
	"hash/crc32"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

var (
	uploadSpec   = OperationSpec{Name: "upload", Method: "POST", Path: "/upload", Body: KindStream}
	downloadSpec = OperationSpec{Name: "download", Method: "GET", Path: "/download", Result: KindStream}
)

const (
	largeSize  = 64 << 20
	chunkSize  = 64 << 10
	waitLimit  = 5 * time.Second
	firstChunk = "first-"
	lastChunk  = "last"
)

func streamRuntime(t *testing.T, url string, middleware ...MiddlewareEntry) *Runtime {
	t.Helper()
	transport, err := NewHTTPTransport("", nil)
	if err != nil {
		t.Fatal(err)
	}
	return &Runtime{BaseURL: url, Transport: transport, Clock: NewFakeClock(0), Middleware: middleware}
}

// gatedReader yields first, then waits for open to close before yielding last: the server must have seen first by then.
type gatedReader struct {
	parts [][]byte
	open  <-chan struct{}
}

func (g *gatedReader) Read(buffer []byte) (int, error) {
	if len(g.parts) == 0 {
		return 0, io.EOF
	}
	if len(g.parts) == 1 {
		select {
		case <-g.open:
		case <-time.After(waitLimit):
			return 0, errors.New("the server never received the first chunk: the body was buffered")
		}
	}
	count := copy(buffer, g.parts[0])
	g.parts[0] = g.parts[0][count:]
	if len(g.parts[0]) == 0 {
		g.parts = g.parts[1:]
	}
	return count, nil
}

// patternReader produces size bytes without holding them: each Read fills the buffer from a repeating pattern.
type patternReader struct {
	left int
}

func (p *patternReader) Read(buffer []byte) (int, error) {
	if p.left == 0 {
		return 0, io.EOF
	}
	if len(buffer) > p.left {
		buffer = buffer[:p.left]
	}
	for i := range buffer {
		buffer[i] = byte((largeSize - p.left + i) % 251)
	}
	p.left -= len(buffer)
	return len(buffer), nil
}

func patternChecksum(t *testing.T) uint32 {
	t.Helper()
	hash := crc32.NewIEEE()
	if _, err := io.CopyBuffer(hash, &patternReader{left: largeSize}, make([]byte, chunkSize)); err != nil {
		t.Fatal(err)
	}
	return hash.Sum32()
}

func TestAStreamBodyIsSentAsItIsReadNotCollected(t *testing.T) {
	seen := make(chan struct{})
	received := make(chan string, 1)
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		first := make([]byte, len(firstChunk))
		if _, err := io.ReadFull(r.Body, first); err != nil {
			t.Error(err)
		}
		close(seen)
		rest, _ := io.ReadAll(r.Body)
		received <- string(first) + string(rest) + " " + r.Header.Get("content-type") + " " + r.TransferEncoding[0]
		w.WriteHeader(204)
	}))
	defer s.Close()

	body := &gatedReader{parts: [][]byte{[]byte(firstChunk), []byte(lastChunk)}, open: seen}
	_, err := Call(context.Background(), streamRuntime(t, s.URL), uploadSpec, Args{Body: body})

	if err != nil {
		t.Fatal(err)
	}
	if got := <-received; got != "first-last application/octet-stream chunked" {
		t.Fatalf("server got %q", got)
	}
}

func TestAStreamResultIsHandedOverAsItArrives(t *testing.T) {
	read := make(chan struct{})
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(firstChunk))
		w.(http.Flusher).Flush()
		select {
		case <-read:
		case <-time.After(waitLimit):
			return
		}
		_, _ = w.Write([]byte(lastChunk))
	}))
	defer s.Close()

	response, err := Call(context.Background(), streamRuntime(t, s.URL), downloadSpec, Args{})
	if err != nil {
		t.Fatal(err)
	}
	stream := response.BodyReader()
	defer stream.Close()
	first := make([]byte, len(firstChunk))
	if _, err := io.ReadFull(stream, first); err != nil || string(first) != firstChunk {
		t.Fatalf("%q %v", first, err)
	}
	if NoContent(response) || len(response.Body) != 0 {
		t.Fatalf("a stream result is neither empty nor buffered: %v", response)
	}
	close(read)
	rest, err := io.ReadAll(stream)
	if err != nil || string(rest) != lastChunk {
		t.Fatalf("%q %v", rest, err)
	}
}

func TestAnErrorAnswerToAStreamResultIsReadWhole(t *testing.T) {
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(404)
		_, _ = w.Write([]byte(`{"message":"no"}`))
	}))
	defer s.Close()

	_, err := Call(context.Background(), streamRuntime(t, s.URL), downloadSpec, Args{})

	var apiError *APIError
	if !errors.As(err, &apiError) || apiError.Status != 404 || apiError.Response.Text() != `{"message":"no"}` {
		t.Fatalf("%v", err)
	}
}

func TestALargeUploadAndDownloadStreamWithoutHoldingThePayload(t *testing.T) {
	want := patternChecksum(t)
	uploaded := make(chan uint32, 1)
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == "POST" {
			hash := crc32.NewIEEE()
			_, _ = io.CopyBuffer(hash, r.Body, make([]byte, chunkSize))
			uploaded <- hash.Sum32()
			w.WriteHeader(204)
			return
		}
		_, _ = io.CopyBuffer(w, &patternReader{left: largeSize}, make([]byte, chunkSize))
	}))
	defer s.Close()
	runtime := streamRuntime(t, s.URL)

	if _, err := Call(context.Background(), runtime, uploadSpec, Args{Body: &patternReader{left: largeSize}}); err != nil {
		t.Fatal(err)
	}
	if got := <-uploaded; got != want {
		t.Fatalf("upload checksum %x, want %x", got, want)
	}
	response, err := Call(context.Background(), runtime, downloadSpec, Args{})
	if err != nil {
		t.Fatal(err)
	}
	stream := response.BodyReader()
	defer stream.Close()
	hash := crc32.NewIEEE()
	count, err := io.CopyBuffer(hash, stream, make([]byte, chunkSize))
	if err != nil || count != largeSize || hash.Sum32() != want || len(response.Body) != 0 {
		t.Fatalf("download %d bytes, checksum %x, want %x: %v", count, hash.Sum32(), want, err)
	}
}

func TestARetriedStreamBodyFailsInsteadOfSendingNothing(t *testing.T) {
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.ReadAll(r.Body)
		w.WriteHeader(503)
	}))
	defer s.Close()
	retry := Entry("retry", func(request Request, next Next, _ Context) (Response, error) {
		if _, err := next(request); err == nil {
			return next(request)
		}
		return Response{}, errors.New("first send failed")
	}, nil)

	_, err := Call(context.Background(), streamRuntime(t, s.URL, retry), uploadSpec, Args{Body: &patternReader{left: 10}})

	if !errors.Is(err, ErrStreamConsumed) {
		t.Fatalf("%v", err)
	}
}

func TestTheMockCollectsAStreamBodySoATestCanReadIt(t *testing.T) {
	mock := NewMockTransport()
	mock.Route("POST", "/upload", nil).Reply(204, nil)
	runtime := &Runtime{BaseURL: "https://api.test", Transport: mock, Clock: NewFakeClock(0)}

	_, err := Call(context.Background(), runtime, uploadSpec, Args{Body: strings.NewReader("abc")})

	if err != nil || len(mock.Calls()) != 1 || mock.Calls()[0].Text() != "abc" || mock.Calls()[0].Stream != nil {
		t.Fatalf("%v %v", mock.Calls(), err)
	}
}

func TestWithStreamReplacesTheBodyAndHidesItsBytes(t *testing.T) {
	request := NewRequest("POST", "https://api.test/upload").WithBody([]byte("old")).WithStream(&patternReader{left: 1})

	if request.Body != nil || request.Text() != "" || request.String() != "Request{Method: POST, URL: https://api.test/upload, Headers: [], Body: stream}" {
		t.Fatalf("%v", request)
	}
	if _, err := ClaimStream(request.Stream); err != nil {
		t.Fatal(err)
	}
	if _, err := ClaimStream(request.Stream); !errors.Is(err, ErrStreamConsumed) {
		t.Fatalf("%v", err)
	}
	if request.WithBody([]byte("new")).Stream != nil {
		t.Fatal("WithBody keeps the stream")
	}
}
