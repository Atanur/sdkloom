// @requirement SDKL-JSON-001
// @requirement SDKL-JSON-002
// @requirement SDKL-JSON-003
package sdkruntime

import (
	"bytes"
	"testing"
)

func TestDateTimesAreRFC3339(t *testing.T) {
	good := []string{"2026-01-01T00:00:00Z", "2026-01-01t00:00:00z", "2024-02-29T23:59:60.123+23:59", "2000-02-29T00:00:00-00:30"}
	bad := []string{"", "x", "2026-01-01", "2026-01-01 00:00:00Z", "2026-13-01T00:00:00Z", "2026-00-01T00:00:00Z", "2026-02-29T00:00:00Z", "1900-02-29T00:00:00Z",
		"2026-04-31T00:00:00Z", "2026-01-01T24:00:00Z", "2026-01-01T00:60:00Z", "2026-01-01T00:00:61Z", "2026-01-01T00:00:00", "2026-01-01T00:00:00.Z",
		"2026-01-01T00:00:00+24:00", "2026-01-01T00:00:00+00:60", "2026-01-01T00:00:00+0000", "2026-01-01T00:00Z"}
	for _, text := range good {
		if got, err := AsDateTime(text, "$"); err != nil || got != text {
			t.Errorf("%q should be a date-time: %v", text, err)
		}
	}
	for _, text := range bad {
		if _, err := AsDateTime(text, "$.at"); err == nil {
			t.Errorf("%q should not be a date-time", text)
		}
	}
	_, err := AsDateTime("x", "$.at")
	if err == nil || err.Error() != `$.at: expected an RFC 3339 date-time, got string "x"` {
		t.Fatalf("got %v", err)
	}
	if _, err := AsDateTime(parse(t, `1`), "$"); err == nil {
		t.Fatal("a number is not a date-time")
	}
}

func TestDatesAndUUIDs(t *testing.T) {
	for _, text := range []string{"2026-01-01", "2024-02-29", "2000-02-29"} {
		if _, err := AsDate(text, "$"); err != nil {
			t.Errorf("%q: %v", text, err)
		}
	}
	for _, text := range []string{"2026-02-29", "2026-1-01", "2026-01-32", "2026-01-01T00:00:00Z", "20260101", "2026-01-0a"} {
		if _, err := AsDate(text, "$"); err == nil {
			t.Errorf("%q should not be a date", text)
		}
	}
	for _, text := range []string{"00000000-0000-4000-8000-000000000000", "ABCDEF01-2345-6789-abcd-ef0123456789"} {
		if got, err := AsUUID(text, "$"); err != nil || got != text {
			t.Errorf("%q: %v", text, err)
		}
	}
	for _, text := range []string{"", "00000000-0000-4000-8000-00000000000", "00000000000040008000000000000000", "0000000g-0000-4000-8000-000000000000", "00000000-0000-4000-8000_000000000000", "{00000000-0000-4000-8000-000000000000}"} {
		if _, err := AsUUID(text, "$.id"); err == nil {
			t.Errorf("%q should not be a UUID", text)
		}
	}
}

func TestBytesAreBase64(t *testing.T) {
	for text, want := range map[string]string{"": "", "YQ==": "a", "YQ": "a", "YWI=": "ab", "YWI": "ab", "YWJj": "abc", "+/8=": "\xfb\xff"} {
		got, err := AsBytes(text, "$")
		if err != nil || got == nil || !bytes.Equal(got, []byte(want)) {
			t.Errorf("%q: %v %v", text, got, err)
		}
	}
	for _, text := range []string{"YQ=", "YQ===", "Y", "YWJjZ", "YQ==YQ==", "Y Q==", "YQ==\n", "-_8=", "YQ=a", "====", "é"} {
		if _, err := AsBytes(text, "$.blob"); err == nil {
			t.Errorf("%q should not decode", text)
		}
	}
	_, err := AsBytes(parse(t, `5`), "$.blob")
	if err == nil || err.Error() != "$.blob: expected base64 bytes, got number 5" {
		t.Fatalf("got %v", err)
	}
	if EncodeBytes([]byte("a")) != "YQ==" || EncodeBytes(nil) != "" || EncodeBytes([]byte{0xfb, 0xff}) != "+/8=" {
		t.Fatal("bytes are written as padded standard base64")
	}
}

func TestUnknownKeepsAnyValueAndNotNullRejectsNull(t *testing.T) {
	value := parse(t, `{"a":[1,null,{"b":2.50}]}`)
	got, err := AsUnknown(value, "$")
	if err != nil {
		t.Fatal(err)
	}
	out, err := EncodeJSON(got)
	if err != nil || string(out) != `{"a":[1,null,{"b":2.50}]}` {
		t.Fatalf("unknown values are written back as received: %s %v", out, err)
	}
	if got, err := AsUnknown(nil, "$"); err != nil || got != nil {
		t.Fatal("null is an unknown value")
	}
	if _, err := NotNull(AsUnknown)(nil, "$.data"); err == nil {
		t.Fatal("null for a non-nullable field is an error")
	}
	if got, err := NotNull(AsUnknown)("x", "$"); err != nil || got != "x" {
		t.Fatal("other values pass")
	}
}

func TestPointersAndKeys(t *testing.T) {
	decoded, err := ToPointer(AsString)("a", "$")
	if err != nil || *decoded != "a" {
		t.Fatal("a pointer to the decoded value")
	}
	if _, err := ToPointer(AsString)(nil, "$.x"); err == nil {
		t.Fatal("null is an error for a non-nullable pointer")
	}
	object := map[string]any{"a": nil, "b": 1}
	if !HasKeys(object, "a", "b") || HasKeys(object, "a", "c") || !HasKeys(object) {
		t.Fatal("keys count when their value is null")
	}
}
