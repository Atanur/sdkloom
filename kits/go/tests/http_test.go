// @requirement SDKL-HTTP-001
// @requirement SDKL-HTTP-002
// @requirement SDKL-HTTP-003
package sdkruntime

import (
	"errors"
	"strings"
	"testing"
)

func TestHeadersAreCaseInsensitiveAndRequestsImmutable(t *testing.T) {
	original := NewRequest("GET", "https://a.test").WithHeader("Accept", "a")
	changed := original.WithHeader("accept", "b").WithURL("https://b.test")

	if got := *changed.Header("ACCEPT"); got != "b" || len(changed.Headers) != 1 {
		t.Fatalf("headers %v", changed.Headers)
	}
	if *original.Header("accept") != "a" || original.URL != "https://a.test" {
		t.Fatal("the original changed")
	}
	if changed.WithoutHeader("Accept").Header("accept") != nil {
		t.Fatal("header not removed")
	}
}

func TestURLsAreBuiltLikeTheTypeScriptKit(t *testing.T) {
	cases := []struct {
		path  map[string]any
		query []QueryParam
		want  string
	}{
		{map[string]any{"id": "a b/c"}, []QueryParam{{"expand", []any{"x", "y"}}, {"skip", nil}, {"flag", true}}, "https://api.test/v1/orders/a%20b%2Fc/items?expand=x&expand=y&flag=true"},
		{map[string]any{"id": "!'()*~-_."}, []QueryParam{{"q", "a b*~!"}}, "https://api.test/v1/orders/!'()*~-_./items?q=a+b*%7E%21"},
		{map[string]any{"id": int64(7)}, []QueryParam{{"x", 1.5}, {"y", 2.0}, {"z", 1e-7}, {"w", 1e23}, {"d", Decimal("1E+3")}}, "https://api.test/v1/orders/7/items?x=1.5&y=2&z=1e-7&w=1e%2B23&d=1000"},
	}
	for _, c := range cases {
		got, err := BuildURL("https://api.test/v1/", "/orders/{id}/items", c.path, c.query)
		if err != nil || got != c.want {
			t.Errorf("got %q (%v), want %q", got, err, c.want)
		}
	}
	_, err := BuildURL("https://a.test", "/x/{id}", map[string]any{}, nil)
	var missing *ArgumentError
	if !errors.As(err, &missing) || missing.Message != "missing path parameter id" {
		t.Fatalf("want a missing path parameter, got %v", err)
	}
}

func TestResponsesReadAsTextAndJSONAnyNumberOfTimes(t *testing.T) {
	response := Response{Status: 200, Headers: []Header{{"Content-Type", "application/json"}}, Body: []byte(`{"a":1}`)}

	first, _ := response.JSON()
	second, _ := response.JSON()
	if JsStr(first.(map[string]any)["a"]) != "1" || JsStr(second.(map[string]any)["a"]) != "1" || response.Text() != `{"a":1}` {
		t.Fatal("body not readable twice")
	}
	if *response.Header("content-type") != "application/json" {
		t.Fatal("header lookup")
	}
	if empty, err := (Response{Status: 204}).JSON(); empty != nil || err != nil {
		t.Fatal("an empty body is nil")
	}
}

func TestAPathParameterOfDotsIsRefused(t *testing.T) {
	for _, value := range []string{".", ".."} {
		_, err := BuildURL("https://a.test", "/f/{id}", map[string]any{"id": value}, nil)
		var argument *ArgumentError
		if !errors.As(err, &argument) || !strings.Contains(argument.Message, "cannot be") {
			t.Fatalf("%q: %v", value, err)
		}
	}
	got, _ := BuildURL("https://a.test", "/f/{id}", map[string]any{"id": "a..b"}, nil)
	if got != "https://a.test/f/a..b" {
		t.Fatalf("%q", got)
	}
}
