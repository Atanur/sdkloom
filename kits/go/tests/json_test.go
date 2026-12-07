// @requirement SDKL-JSON-001
// @requirement SDKL-JSON-002
// @requirement SDKL-JSON-003
// @requirement SDKL-JSON-004
package sdkruntime

import (
	"strings"
	"testing"
)

func parse(t *testing.T, text string) any {
	t.Helper()
	value, err := ParseJSON([]byte(text))
	if err != nil {
		t.Fatal(err)
	}
	return value
}

func TestDecodersCheckTypesAndNamePaths(t *testing.T) {
	object, _ := AsObject(parse(t, `{"n":2.0,"big":9007199254740993,"d":"10.50","e":"brand_new","x":"s"}`), "$")

	if n, err := Required(object, "n", "$", AsInteger); err != nil || n != 2 {
		t.Fatalf("2.0 is an integer: %v %v", n, err)
	}
	if big, _ := Required(object, "big", "$", AsInteger); big != 9007199254740993 {
		t.Fatalf("64-bit integers stay exact, got %d", big)
	}
	if d, _ := Required(object, "d", "$", AsDecimal); d != "10.50" {
		t.Fatalf("decimal digits kept, got %s", d)
	}
	if e, _ := Required(object, "e", "$", AsEnum("a", "b")); e != "brand_new" {
		t.Fatal("unknown enum values are kept")
	}
	_, err := Required(object, "x", "$", AsInteger)
	if err == nil || err.Error() != `$.x: expected an integer, got string "s"` {
		t.Fatalf("got %v", err)
	}
	_, err = Required(object, "missing", "$", AsString)
	if err == nil || err.Error() != "$.missing: is required" {
		t.Fatalf("got %v", err)
	}
	_, err = AsList(AsInteger)([]any{"1"}, "$.items")
	if err == nil || !strings.HasPrefix(err.Error(), "$.items[0]:") {
		t.Fatalf("got %v", err)
	}
}

func TestInt64KeepsEveryDigitAndRefusesWhatDoesNotFit(t *testing.T) {
	object, _ := AsObject(parse(t, `{"max":9223372036854775807,"min":-9223372036854775808,"over":9223372036854775808,"under":-9223372036854775809}`), "$")

	if max, err := Required(object, "max", "$", AsInteger); err != nil || max != 9223372036854775807 {
		t.Fatalf("the largest int64 stays exact, got %d %v", max, err)
	}
	if min, err := Required(object, "min", "$", AsInteger); err != nil || min != -9223372036854775808 {
		t.Fatalf("the smallest int64 stays exact, got %d %v", min, err)
	}
	for _, name := range []string{"over", "under"} {
		if _, err := Required(object, name, "$", AsInteger); err == nil {
			t.Fatalf("%s does not fit 64 bits and must be a decode error", name)
		}
	}
}

func TestOptionalAndNullableFields(t *testing.T) {
	object, _ := AsObject(parse(t, `{"a":null,"b":"x"}`), "$")

	absent, _ := Optional(object, "missing", "$", AsString)
	null, _ := Required(object, "a", "$", Nullable(AsString))
	present, _ := Optional(object, "b", "$", Nullable(AsString))
	if absent.Set || null != nil || !present.Set || *present.Value != "x" {
		t.Fatalf("absent %v null %v present %v", absent, null, present)
	}
	// Many servers send null for a field they leave out: for an optional field that cannot be null it reads as absent,
	// while a nullable one keeps the null.
	nullAsAbsent, err := Optional(object, "a", "$", AsString)
	nullKept, _ := Optional(object, "a", "$", Nullable(AsString))
	if err != nil || nullAsAbsent.Set || !nullKept.Set || nullKept.Value != nil {
		t.Fatalf("null as absent %v (%v), kept %v", nullAsAbsent, err, nullKept)
	}
	if Some(3).Or(1) != 3 || (Opt[int]{}).Or(1) != 1 {
		t.Fatal("Or")
	}
	extra := Extra(object, "a")
	if len(extra) != 1 || extra["b"] != "x" {
		t.Fatalf("extra %v", extra)
	}
}

func TestDecimalsArePlainAndExact(t *testing.T) {
	for text, want := range map[string]string{"1E+3": "1000", "1.5e-2": "0.015", "-0.0": "0.0", "12.30": "12.30"} {
		if got, _ := AsDecimal(parse(t, text), "$"); string(got) != want {
			t.Errorf("%s: got %s, want %s", text, got, want)
		}
	}
}

type point struct{ x Opt[int64] }

func (p point) ToJSON() map[string]any {
	data := map[string]any{"kind": "point", "x": Unset}
	if value, ok := p.x.Get(); ok {
		data["x"] = value
	}
	return data
}

func TestEncodingIsCompactSortedAndLeavesOutUnsetFields(t *testing.T) {
	encoded, err := EncodeJSON(map[string]any{"b": Unset, "a": int64(1), "c": "ş<&>", "d": Decimal("1.50"), "e": nil, "f": tenth + 0.2, "p": point{}})

	want := `{"a":1,"c":"ş<&>","d":"1.50","e":null,"f":0.30000000000000004,"p":{"kind":"point"}}`
	if err != nil || string(encoded) != want {
		t.Fatalf("got %s (%v)", encoded, err)
	}
}

func TestEncodersTurnTypedValuesIntoJSONData(t *testing.T) {
	encoded, err := EncodeJSON(map[string]any{
		"list":  EncodeList([]string{"a", "b"}, Plain[string]),
		"empty": EncodeList([]int64(nil), Plain[int64]),
		"map":   EncodeMap(map[string]int64{"x": 1}, Plain[int64]),
		"null":  EncodeNullable[string](nil, Plain[string]),
		"some":  EncodeNullable(Ptr("v"), Plain[string]),
		"opt":   OptValue(Some(int64(3))),
		"none":  OptValue(Opt[int64]{}),
	})
	want := `{"empty":[],"list":["a","b"],"map":{"x":1},"none":null,"null":null,"opt":3,"some":"v"}`
	if err != nil || string(encoded) != want {
		t.Fatalf("got %s (%v)", encoded, err)
	}
}

func TestParseJSONRejectsTrailingTextLikeJSONParse(t *testing.T) {
	for _, text := range []string{"1]", "{} }", "1 2", "{} x"} {
		if _, err := ParseJSON([]byte(text)); err == nil {
			t.Fatalf("%q parsed; JSON.parse rejects it", text)
		}
	}
	if value := parse(t, " [1] \n"); len(value.([]any)) != 1 {
		t.Fatalf("whitespace after a value is fine, got %v", value)
	}
}

func TestJSONKindNamesWhatJSONCallsAValue(t *testing.T) {
	kinds := []string{}
	for _, text := range []string{`null`, `"a"`, `true`, `1.5`, `[1]`, `{"a":1}`} {
		kinds = append(kinds, JSONKind(parse(t, text)))
	}

	if got := strings.Join(kinds, ","); got != "null,string,boolean,number,array,object" {
		t.Fatalf("kinds: %s", got)
	}
	if JSONKind(struct{}{}) != "other" {
		t.Fatal("a Go struct is not JSON")
	}
	err := OneOfMismatch("$.to", []string{"string", "array"}, parse(t, `5`))
	if err.Error() != "$.to: expected a value of one of these JSON kinds: string, array, got number 5" {
		t.Fatalf("message: %v", err)
	}
}
