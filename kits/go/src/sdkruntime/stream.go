// sdkloom Go kit: stream request bodies, read once and never collected.
package sdkruntime

import (
	"errors"
	"io"
	"sync/atomic"
)

// @block       http.stream_body
// @summary     A stream request body is handed to the transport as an io.Reader and sent as it is read, never collected in memory. It can be sent once: a second send (a retry) fails with ErrStreamConsumed instead of sending an empty body.
// @versions    >=1.18
// @source      [1] https://pkg.go.dev/io
// @quote       [1] "Reader is the interface that wraps the basic Read method."
// @retrieved   2026-12-11
// @tests       tests/stream_test.go
// @requirement SDKL-HTTP-014

// ErrStreamConsumed is the error of a request whose stream body was already sent, so it cannot be sent again.
var ErrStreamConsumed = errors.New("the request body is a stream that was already sent; a stream can be sent once, so it cannot be retried")

// onceReader is a stream body that one send claims; later sends fail instead of reading a drained stream.
type onceReader struct {
	reader  io.Reader
	claimed int32
}

// OnceReader wraps a stream body so it can be sent once; a reader that is already one is returned as it is.
func OnceReader(reader io.Reader) io.Reader {
	if reader == nil {
		return nil
	}
	if once, ok := reader.(*onceReader); ok {
		return once
	}
	return &onceReader{reader: reader}
}

func (o *onceReader) Read(buffer []byte) (int, error) {
	return o.reader.Read(buffer)
}

// ClaimStream returns the reader to send a request's stream body from, or ErrStreamConsumed when it was already sent.
// Transports call it once per send; a stream not made by OnceReader is returned as it is.
func ClaimStream(stream io.Reader) (io.Reader, error) {
	once, ok := stream.(*onceReader)
	if !ok {
		return stream, nil
	}
	if !atomic.CompareAndSwapInt32(&once.claimed, 0, 1) {
		return nil, ErrStreamConsumed
	}
	return once.reader, nil
}

// @end
