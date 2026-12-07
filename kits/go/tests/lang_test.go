// @requirement SDKL-XPILE-001
// @requirement SDKL-HELP-001
package sdkruntime

import (
	"errors"
	"math"
	"reflect"
	"regexp"
	"testing"
)

// A variable, so 0.1 + 0.2 is computed in float64 rather than folded as an exact constant.
var tenth = 0.1

func TestStringConvertsValuesLikeJavaScript(t *testing.T) {
	cases := []struct {
		value any
		want  string
	}{
		{nil, "null"}, {true, "true"}, {int64(2), "2"}, {2.0, "2"}, {math.Copysign(0, -1), "0"}, {0.5, "0.5"},
		{1e21, "1e+21"}, {1e-7, "1e-7"}, {1e-5, "0.00001"}, {-2.5e-6, "-0.0000025"}, {123456789012.5, "123456789012.5"},
		{tenth + 0.2, "0.30000000000000004"}, {1e23, "1e+23"}, {8.700326121778885e16, "87003261217788850"}, {math.Pow(2, -44), "5.684341886080802e-14"},
		{math.NaN(), "NaN"}, {math.Inf(1), "Infinity"}, {[]any{int64(1), "a", nil}, "1,a,"}, {map[string]any{"a": 1}, "[object Object]"},
	}
	for _, c := range cases {
		if got := JsStr(c.value); got != c.want {
			t.Errorf("String(%v): got %q, want %q", c.value, got, c.want)
		}
	}
}

func TestNumberParsesTextLikeJavaScript(t *testing.T) {
	cases := map[string]float64{" 12 ": 12, "": 0, "0x1F": 31, "-1.5": -1.5, "1e3": 1000, "Infinity": math.Inf(1), "\u00a0 7 \ufeff": 7}
	for text, want := range cases {
		if got := JsNumber(text); got != want {
			t.Errorf("Number(%q): got %v, want %v", text, got, want)
		}
	}
	if !math.IsNaN(JsNumber("12px")) {
		t.Error("12px is NaN")
	}
}

func TestOperatorsFollowJavaScript(t *testing.T) {
	if JsMod(-7, 3) != -1 || JsMod(7, -3) != 1 || !math.IsNaN(JsMod(1, 0)) {
		t.Error("% takes the sign of the dividend")
	}
	if !math.IsInf(JsDiv(1, 0), 1) || !math.IsInf(JsDiv(-1, 0), -1) || !math.IsNaN(JsDiv(0, 0)) {
		t.Error("division by zero")
	}
	if !math.IsInf(JsPow(0, -1), 1) || !math.IsNaN(JsPow(-8, 1.0/3)) || !math.IsNaN(JsPow(1, math.Inf(1))) {
		t.Error("powers")
	}
	if !JsSame(int64(2), 2.0) || JsSame(true, int64(1)) || !JsSame(nil, nil) || JsSame("1", int64(1)) {
		t.Error("===")
	}
}

func TestBase64AndFieldReads(t *testing.T) {
	if encoded, _ := JsBtoa("user:pä"); encoded != "dXNlcjpw5A==" {
		t.Errorf("btoa: %s", encoded)
	}
	if _, err := JsBtoa("ş"); err == nil {
		t.Error("a character above U+00FF fails")
	}
	if value, _ := JsGet(map[string]any{"token": "t"}, "token"); value != "t" {
		t.Error("field read")
	}
	if value, _ := JsGet([]any{1}, "token"); value != nil {
		t.Error("a field of a non-object is undefined")
	}
	if _, err := JsGet(nil, "token"); err == nil {
		t.Error("reading from null fails")
	}
	if JsMessage(errors.New("boom")) != "boom" {
		t.Error("message")
	}
}

func TestMiddlewareHelpers(t *testing.T) {
	seen := map[string]bool{}
	for i := 0; i < 100; i++ {
		id := RandomUUID()
		if !regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`).MatchString(id) || seen[id] {
			t.Fatalf("bad or repeated UUID %q", id)
		}
		seen[id] = true
	}
	if got := HmacSha256Hex("Jefe", "what do ya want for nothing?"); got != "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843" {
		t.Fatal(got)
	}
	if got := HmacSha256Base64("Jefe", "what do ya want for nothing?"); got != "W9zBRr9gdU5qBCQmCJV1x1oAPwidJzmDnexYuWTsOEM=" {
		t.Fatal(got)
	}
	if got := NewRequest("POST", "https://a.example").WithBody([]byte(`{"é":1}`)).Text(); got != `{"é":1}` {
		t.Fatal(got)
	}
}

const smile = "\U0001F600"

func TestStringPositionsCountUTF16UnitsLikeJavaScript(t *testing.T) {
	text := "a" + smile + "bc"
	if JsLength(text) != 5 || JsIndexOf(text, "c") != 4 || JsIndexOf(text, "nope") != -1 || JsIndexOf(text, "") != 0 {
		t.Errorf("length %d, indexOf c %d", JsLength(text), JsIndexOf(text, "c"))
	}
	if JsSliceFrom(text, 3) != "bc" || JsSlice(text, 0, 1) != "a" {
		t.Errorf("slice: %q %q", JsSliceFrom(text, 3), JsSlice(text, 0, 1))
	}
	for _, c := range []struct {
		start, end int64
		want       string
	}{{-3, -1, "ll"}, {2, 1, ""}, {-100, 100, "hello"}} {
		if got := JsSlice("hello", c.start, c.end); got != c.want {
			t.Errorf("slice(%d, %d): got %q, want %q", c.start, c.end, got, c.want)
		}
	}
}

func TestTrimStripsExactlyTheJavaScriptWhiteSpace(t *testing.T) {
	if got := JsTrim("\u00a0\ufeff\u2028 x y \u3000\t\n"); got != "x y" {
		t.Errorf("trim: %q", got)
	}
	// U+180E and U+200B are not white space in JavaScript.
	if JsLength(JsTrim("\u180e\u200bx\u200b\u180e")) != 5 {
		t.Error("trim removed more than JavaScript does")
	}
}

func TestSplitKeepsEveryPiece(t *testing.T) {
	if got := JsSplit("a,,b,", ","); !reflect.DeepEqual(got, []any{"a", "", "b", ""}) {
		t.Errorf("split: %q", got)
	}
	if got := JsSplit("", ","); !reflect.DeepEqual(got, []any{""}) {
		t.Errorf("split of nothing: %q", got)
	}
}

func TestSortsStringsByUTF16UnitsAndNumbersByValue(t *testing.T) {
	got, err := JsSortStrings([]any{"b", "\uff61", smile, "a", "B"})
	if err != nil || !reflect.DeepEqual(got, []any{"B", "a", "b", smile, "\uff61"}) {
		t.Errorf("sort: %q %v", got, err)
	}
	numbers, err := JsSortNumbers([]any{int64(10), int64(9), 1.5, int64(-2)}, false)
	if err != nil || !reflect.DeepEqual(numbers, []any{int64(-2), 1.5, int64(9), int64(10)}) {
		t.Errorf("ascending: %v %v", numbers, err)
	}
	numbers, _ = JsSortNumbers([]any{int64(10), int64(9), 1.5, int64(-2)}, true)
	if !reflect.DeepEqual(numbers, []any{int64(10), int64(9), 1.5, int64(-2)}) {
		t.Errorf("descending: %v", numbers)
	}
	if _, err := JsSortNumbers([]any{int64(1), "2"}, false); err == nil {
		t.Error("a string among numbers must fail")
	}
	if _, err := JsJoin([]any{"a", int64(1)}, ","); err == nil {
		t.Error("a number among strings must fail")
	}
}
