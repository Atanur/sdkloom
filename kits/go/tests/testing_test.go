// @requirement SDKL-MOCK-001
// @requirement SDKL-MOCK-002
package sdkruntime

import (
	"context"
	"strings"
	"testing"
)

func send(transport *MockTransport, method, url string) (Response, error) {
	return transport.Send(context.Background(), NewRequest(method, url), SendOptions{})
}

func TestRoutesMatchPathTemplatesAndRecordCalls(t *testing.T) {
	transport := NewMockTransport()
	route := transport.Route("GET", "/orders/{id}", nil).ReplyJSON(200, map[string]any{"id": "1"})

	response, err := send(transport, "GET", "https://a.test/orders/42?x=1")
	if err != nil || response.Text() != `{"id":"1"}` || len(route.Calls()) != 1 {
		t.Fatalf("%v %v", response, err)
	}
	if _, err := send(transport, "GET", "https://a.test/orders/42/items"); err == nil || !strings.Contains(err.Error(), "no mock for GET /orders/42/items") {
		t.Fatalf("got %v", err)
	}
}

func TestOperationMocksCheckValuesAndAnswerInOrder(t *testing.T) {
	transport := NewMockTransport()
	decode := func(value any, path string) (map[string]any, error) {
		object, err := AsObject(value, path)
		if err == nil {
			_, err = Required(object, "id", path, AsString)
		}
		return object, err
	}
	mock := NewOperationMock("getOrder", transport.Route("GET", "/orders/{id}", nil), decode, nil)

	mock.Fails(404, map[string]any{"message": "no"}).Then().Raises(ErrNoResponse).Then().Returns(map[string]any{"id": "1"})

	first, _ := send(transport, "GET", "https://a.test/orders/1")
	_, second := send(transport, "GET", "https://a.test/orders/1")
	third, _ := send(transport, "GET", "https://a.test/orders/1")
	fourth, _ := send(transport, "GET", "https://a.test/orders/1")
	if first.Status != 404 || second != ErrNoResponse || third.Text() != `{"id":"1"}` || fourth.Text() != `{"id":"1"}` || len(mock.Calls()) != 4 {
		t.Fatalf("%v %v %v %v", first, second, third, fourth)
	}
	defer func() {
		if recovered := recover(); recovered == nil || !strings.Contains(recovered.(string), "$.id: is required") {
			t.Fatalf("a value that does not decode is refused, got %v", recovered)
		}
	}()
	mock.Returns(map[string]any{"name": "x"})
}

func TestWhenNarrowsAMockToMatchingRequests(t *testing.T) {
	transport := NewMockTransport()
	mock := NewOperationMock[map[string]any]("who", transport.Route("GET", "/who/{id}", nil), nil, nil)
	mock.Returns(map[string]any{"who": "anyone"})
	mock.When(func(r Request) bool { return strings.HasSuffix(r.URL, "/vip") }).Returns(map[string]any{"who": "vip"})

	vip, _ := send(transport, "GET", "https://a.test/who/vip")
	other, _ := send(transport, "GET", "https://a.test/who/x")
	if vip.Text() != `{"who":"vip"}` || other.Text() != `{"who":"anyone"}` {
		t.Fatalf("%s %s", vip.Text(), other.Text())
	}
}

func TestBytesAreReturnedAsTheBody(t *testing.T) {
	transport := NewMockTransport()
	NewOperationMock[[]byte]("download", transport.Route("GET", "/f", nil), nil, nil).Returns([]byte{1, 2})

	response, _ := send(transport, "GET", "https://a.test/f")
	if len(response.Body) != 2 || response.Body[1] != 2 {
		t.Fatalf("%v", response.Body)
	}
}

func TestTheFakeClockMovesOnlyWhenTold(t *testing.T) {
	clock := NewFakeClock(5)
	clock.Sleep(10)
	clock.Advance(1)
	if clock.Now() != 16 {
		t.Fatalf("now %d", clock.Now())
	}
}

func TestARouteWithAnswersBeatsALaterOneWithout(t *testing.T) {
	transport := NewMockTransport()
	transport.Route("GET", "/users/me", nil).Reply(200, nil)
	byID := transport.Route("GET", "/users/{id}", nil)

	if response, err := send(transport, "GET", "https://a.test/users/me"); err != nil || response.Status != 200 {
		t.Fatalf("%v %v", response, err)
	}
	if _, err := send(transport, "GET", "https://a.test/users/7"); err == nil || !strings.Contains(err.Error(), "has no answer") {
		t.Fatalf("got %v", err)
	}
	byID.Reply(204, nil)
	if response, _ := send(transport, "GET", "https://a.test/users/me"); response.Status != 204 {
		t.Fatalf("later answered route should win, got %d", response.Status)
	}
}

func TestReservedPlaceholderSpansSegmentsInURLsAndRoutes(t *testing.T) {
	transport := NewMockTransport()
	transport.Route("GET", "/files/{+path}/meta", nil).Reply(200, nil)
	if response, err := send(transport, "GET", "https://a.test/files/a/b/meta"); err != nil || response.Status != 200 {
		t.Fatalf("%v %v", response, err)
	}
	if _, err := send(transport, "GET", "https://a.test/files/meta"); err == nil {
		t.Fatal("matched without a segment")
	}
	url, err := BuildURL("https://a.test", "/files/{+path}", map[string]any{"path": "docs/a b/ç.txt"}, nil)
	if err != nil || url != "https://a.test/files/docs/a%20b/%C3%A7.txt" {
		t.Fatalf("%q %v", url, err)
	}
	if _, err := BuildURL("https://a.test", "/files/{+path}", map[string]any{"path": "docs/../secret"}, nil); err == nil {
		t.Fatal("dot segment accepted")
	}
}

func TestTextAndOptionalMocksAnswerTextAndNoContent(t *testing.T) {
	transport := NewMockTransport()
	NewTextMock("export", transport.Route("GET", "/export", nil)).Returns("id,name\r\n")
	latest := NewOptionalMock[string]("latest", transport.Route("GET", "/latest", nil), nil, nil, false)
	latest.Returns(Opt[string]{})
	typed := NewOptionalMock[string]("typed", transport.Route("GET", "/typed", nil), nil, nil, true)
	typed.Returns(Some("hello"))
	jsonMock := NewOptionalMock[string]("json", transport.Route("GET", "/json", nil), nil, nil, false)
	jsonMock.Returns(Some("quoted"))

	text, _ := send(transport, "GET", "https://a.test/export")
	none, _ := send(transport, "GET", "https://a.test/latest")
	hello, _ := send(transport, "GET", "https://a.test/typed")
	quoted, _ := send(transport, "GET", "https://a.test/json")

	if text.Text() != "id,name\r\n" || none.Status != 204 || hello.Text() != "hello" || quoted.Text() != `"quoted"` {
		t.Fatal(text, none, hello, quoted)
	}
	if got := text.Header("content-type"); got == nil || *got != "text/plain; charset=utf-8" {
		t.Fatal(got)
	}
}
