// @requirement SDKL-SSE-001
package sdkruntime

import (
	"errors"
	"io"
	"reflect"
	"strings"
	"testing"
)

// pieces hands over the given parts one Read at a time, like a network stream.
type pieces struct {
	parts [][]byte
	after error
}

func (p *pieces) Read(buffer []byte) (int, error) {
	if len(p.parts) == 0 {
		if p.after != nil {
			return 0, p.after
		}
		return 0, io.EOF
	}
	count := copy(buffer, p.parts[0])
	p.parts[0] = p.parts[0][count:]
	if len(p.parts[0]) == 0 {
		p.parts = p.parts[1:]
	}
	return count, nil
}

func (p *pieces) Close() error { return nil }

func textEvents(t *testing.T, stream *EventStream[string]) []ServerSentEvent[string] {
	t.Helper()
	var found []ServerSentEvent[string]
	for stream.Next() {
		found = append(found, stream.Event())
	}
	if err := stream.Err(); err != nil {
		t.Fatal(err)
	}
	return found
}

func streamOf(parts ...string) Response {
	body := &pieces{}
	for _, part := range parts {
		body.parts = append(body.parts, []byte(part))
	}
	return Response{Status: 200, Stream: body}
}

func TestEventStreamParsesTypesMultiLineDataIdsCommentsAndEveryLineEnding(t *testing.T) {
	stream := "\uFEFF: comment\r\nevent: created\r\ndata: {\"a\":1}\r\nid: 7\r\n\r\ndata:first\ndata: second\n\nretry: 10\rdata:  spaced\r\r"
	got := textEvents(t, NewEventStream[string](streamOf(stream), nil))
	want := []ServerSentEvent[string]{{"created", "7", `{"a":1}`}, {"message", "7", "first\nsecond"}, {"message", "7", " spaced"}}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got %q, want %q", got, want)
	}
}

func TestEventStreamSplitsAcrossReadsAndDropsAnUnfinishedEvent(t *testing.T) {
	euro := "data: €\r\n\r\n"
	got := textEvents(t, NewEventStream[string](streamOf(euro[:7], euro[7:10], euro[10:], "data: dropped\n"), nil))
	if want := []ServerSentEvent[string]{{"message", "", "€"}}; !reflect.DeepEqual(got, want) {
		t.Fatalf("got %q, want %q", got, want)
	}
	got = textEvents(t, NewEventStream[string](streamOf("event: ping\n\ndata\n\nid\ndata: x\n\n"), nil))
	if want := []ServerSentEvent[string]{{"message", "", ""}, {"message", "", "x"}}; !reflect.DeepEqual(got, want) {
		t.Fatalf("got %q, want %q", got, want)
	}
}

func TestEventStreamYieldsAnEventBeforeTheStreamEndsAndReportsReadErrors(t *testing.T) {
	broken := errors.New("connection reset")
	stream := NewEventStream[string](Response{Status: 200, Stream: &pieces{parts: [][]byte{[]byte("data: one\n\n")}, after: broken}}, nil)
	if !stream.Next() || stream.Event().Data != "one" {
		t.Fatalf("first event: %v", stream.Event())
	}
	if stream.Next() || !errors.Is(stream.Err(), broken) {
		t.Fatalf("want the read error, got %v", stream.Err())
	}
}

func TestEventStreamDecodesJSONFailsOnInvalidDataAndOpensLazily(t *testing.T) {
	amount := func(value any, path string) (int64, error) {
		fields, err := AsObject(value, path)
		if err != nil {
			return 0, err
		}
		n, err := AsInteger(fields["n"], path+".n")
		return n * 10, err
	}
	opened := 0
	lazy := LazyEvents(func() (*EventStream[int64], error) {
		opened++
		return NewEventStream(streamOf(`data: {"n": 2}`+"\n\n"), amount), nil
	})
	if opened != 0 {
		t.Fatal("opened before Next")
	}
	if !lazy.Next() || lazy.Event().Data != 20 || lazy.Next() || lazy.Err() != nil || opened != 1 {
		t.Fatalf("lazy stream: %v %v %d", lazy.Event(), lazy.Err(), opened)
	}
	failing := LazyEvents(func() (*EventStream[int64], error) { return nil, errors.New("refused") })
	if failing.Next() || failing.Err() == nil {
		t.Fatal("want the open error")
	}
	invalid := NewEventStream(streamOf("data: {nope\n\n"), amount)
	var decodeErr *DecodeError
	if invalid.Next() || !errors.As(invalid.Err(), &decodeErr) || !strings.HasPrefix(decodeErr.Message, "the event data is not JSON") {
		t.Fatalf("want a DecodeError, got %v", invalid.Err())
	}
}

func TestEncodeEventsWritesWhatTheParserReadsBack(t *testing.T) {
	encoded, err := EncodeEvents([]ServerSentEvent[map[string]any]{{"created", "1", map[string]any{"note": "two\nlines"}}}, func(value map[string]any) any { return value })
	if err != nil {
		t.Fatal(err)
	}
	text, _ := EncodeEvents([]ServerSentEvent[string]{{"message", "", "first line\nsecond line"}}, nil)
	got := textEvents(t, NewEventStream[string](streamOf(string(encoded)+string(text)), nil))
	want := []ServerSentEvent[string]{{"created", "1", `{"note":"two\nlines"}`}, {"message", "1", "first line\nsecond line"}}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got %q, want %q", got, want)
	}
}
