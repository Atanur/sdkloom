// sdkloom Go kit: reading a stream of server-sent events.
package sdkruntime

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"strings"
)

// @block       sse.parse
// @summary     Reads a text/event-stream response as it arrives, like bufio.Scanner: splits lines on CRLF, LF or CR (also across reads), collects event, data and id fields, dispatches on a blank line, drops an unfinished event at the end, and decodes each event's data (JSON for a typed stream, text for a string stream). Close stops early.
// @versions    >=1.18
// @source      [1] https://html.spec.whatwg.org/multipage/server-sent-events.html
// @quote       [1] "Event streams in this format must always be encoded as UTF-8."
// @quote       [1] "Once the end of the file is reached, any pending data must be discarded."
// @quote       [1] "If value starts with a U+0020 SPACE"
// @source      [2] https://pkg.go.dev/io#Reader
// @quote       [2] "Read reads up to len(p) bytes into p."
// @retrieved   2026-12-06
// @tests       tests/sse_test.go
// @requirement SDKL-SSE-001

// ServerSentEvent is one server-sent event: its type ("message" unless the server named one), the last event ID and its data.
type ServerSentEvent[T any] struct {
	Event string
	ID    string
	Data  T
}

// EventStream reads server-sent events:
//
//	events := client.WatchEvents(ctx, params)
//	defer events.Close()
//	for events.Next() {
//		use(events.Event())
//	}
//	if err := events.Err(); err != nil { … }
type EventStream[T any] struct {
	open    func() (*EventStream[T], error)
	opened  *EventStream[T]
	body    io.ReadCloser
	decode  Decoder[T]
	chunk   []byte
	buffer  []byte
	line    []byte
	crLast  bool
	first   bool
	kind    string
	data    *strings.Builder
	lastID  string
	current ServerSentEvent[T]
	err     error
	done    bool
}

// NewEventStream reads the events of a response; decode reads each event's JSON data, or nil keeps it as text (T string).
func NewEventStream[T any](response Response, decode Decoder[T]) *EventStream[T] {
	return &EventStream[T]{body: response.BodyReader(), decode: decode, chunk: make([]byte, 8192), first: true}
}

// LazyEvents is an event stream whose request is sent by the first Next.
func LazyEvents[T any](open func() (*EventStream[T], error)) *EventStream[T] {
	return &EventStream[T]{open: open}
}

// EncodeEvents writes events in the event-stream format (mocks and tests); encode writes data as JSON, nil keeps text.
func EncodeEvents[T any](events []ServerSentEvent[T], encode func(T) any) ([]byte, error) {
	var out strings.Builder
	for _, event := range events {
		var text string
		if encode == nil {
			text = toText(any(event.Data))
		} else {
			encoded, err := EncodeJSON(encode(event.Data))
			if err != nil {
				return nil, err
			}
			text = string(encoded)
		}
		if event.Event != "message" && event.Event != "" {
			out.WriteString("event: " + event.Event + "\n")
		}
		if event.ID != "" {
			out.WriteString("id: " + event.ID + "\n")
		}
		for _, part := range strings.Split(strings.NewReplacer("\r\n", "\n", "\r", "\n").Replace(text), "\n") {
			out.WriteString("data: " + part + "\n")
		}
		out.WriteString("\n")
	}
	return []byte(out.String()), nil
}

func toText(value any) string {
	if text, ok := value.(string); ok {
		return text
	}
	encoded, _ := json.Marshal(value)
	return string(encoded)
}

func (s *EventStream[T]) source() *EventStream[T] {
	if s.open != nil {
		open := s.open
		s.open = nil
		opened, err := open()
		if err != nil {
			s.err = err
			s.done = true
			return s
		}
		s.opened = opened
	}
	if s.opened != nil {
		return s.opened
	}
	return s
}

// Next reads up to the next event and reports whether there is one.
func (s *EventStream[T]) Next() bool {
	source := s.source()
	if source != s {
		return source.Next()
	}
	for !s.done {
		if event, ok := s.readLine(); ok {
			s.current = event
			return true
		}
	}
	return false
}

// Event returns the event Next found.
func (s *EventStream[T]) Event() ServerSentEvent[T] {
	if s.opened != nil {
		return s.opened.Event()
	}
	return s.current
}

// Err reports why the stream stopped early; nil when it simply ended.
func (s *EventStream[T]) Err() error {
	if s.opened != nil {
		return s.opened.Err()
	}
	return s.err
}

// Close stops reading and ends the request.
func (s *EventStream[T]) Close() error {
	s.open = nil
	s.done = true
	if s.opened != nil {
		return s.opened.Close()
	}
	if s.body != nil {
		return s.body.Close()
	}
	return nil
}

// readLine handles one line; it returns an event when the line was the blank line ending one.
func (s *EventStream[T]) readLine() (ServerSentEvent[T], bool) {
	for {
		if len(s.buffer) == 0 {
			count, err := s.body.Read(s.chunk)
			s.buffer = s.chunk[:count]
			if count == 0 && err != nil {
				if !errors.Is(err, io.EOF) {
					s.err = err
				}
				s.done = true
				_ = s.body.Close()
				return ServerSentEvent[T]{}, false
			}
		}
		value := s.buffer[0]
		s.buffer = s.buffer[1:]
		if s.crLast {
			s.crLast = false
			if value == '\n' {
				continue
			}
		}
		if value == '\r' || value == '\n' {
			s.crLast = value == '\r'
			text := s.text()
			return s.handle(text)
		}
		s.line = append(s.line, value)
	}
}

func (s *EventStream[T]) text() string {
	line := s.line
	s.line = nil
	if s.first {
		s.first = false
		// One leading byte order mark is not part of the stream.
		line = bytes.TrimPrefix(line, []byte{0xEF, 0xBB, 0xBF})
	}
	return strings.ToValidUTF8(string(line), "\uFFFD")
}

func (s *EventStream[T]) handle(text string) (ServerSentEvent[T], bool) {
	if text == "" {
		if s.data == nil {
			s.kind = ""
			return ServerSentEvent[T]{}, false
		}
		data := strings.TrimSuffix(s.data.String(), "\n")
		kind := s.kind
		if kind == "" {
			kind = "message"
		}
		s.kind, s.data = "", nil
		value, err := s.read(data)
		if err != nil {
			s.err = err
			s.done = true
			_ = s.body.Close()
			return ServerSentEvent[T]{}, false
		}
		return ServerSentEvent[T]{Event: kind, ID: s.lastID, Data: value}, true
	}
	if strings.HasPrefix(text, ":") {
		return ServerSentEvent[T]{}, false
	}
	field, value := text, ""
	if colon := strings.IndexByte(text, ':'); colon >= 0 {
		field, value = text[:colon], strings.TrimPrefix(text[colon+1:], " ")
	}
	switch {
	case field == "event":
		s.kind = value
	case field == "data":
		if s.data == nil {
			s.data = &strings.Builder{}
		}
		s.data.WriteString(value + "\n")
	case field == "id" && !strings.Contains(value, "\x00"):
		s.lastID = value
	}
	return ServerSentEvent[T]{}, false
}

func (s *EventStream[T]) read(data string) (T, error) {
	var zero T
	if s.decode == nil {
		text, ok := any(data).(T)
		if !ok {
			return zero, &DecodeError{Path: "$", Message: "an event stream without a decoder has string data"}
		}
		return text, nil
	}
	parsed, err := ParseJSON([]byte(data))
	if err != nil {
		return zero, &DecodeError{Path: "$", Message: "the event data is not JSON: " + err.Error()}
	}
	return s.decode(parsed, "$")
}

// @end
