// sdkloom Go kit: dates, UUIDs, bytes inside JSON, unknown values and pointers for recursive fields.
package sdkruntime

import (
	"encoding/base64"
	"strings"
)

// @block       models.types
// @summary     Decodes the string types and the any-value type of a model: datetime and date (RFC 3339) and uuid are checked and kept as the string received; bytes inside JSON are base64 (standard alphabet, padding written, optional when read); unknown is any JSON value, kept as received. A oneOf reads an object by the first object variant whose required fields it has.
// @versions    >=1.18
// @source      [1] https://www.rfc-editor.org/rfc/rfc3339#section-5.6
// @quote       [1] "date-time       = full-date "T" full-time"
// @source      [2] https://www.rfc-editor.org/rfc/rfc4648#section-4
// @quote       [2] "The Base 64 encoding is designed to represent arbitrary sequences of octets in a form that allows the use of both upper- and lowercase letters but that need not be human readable."
// @retrieved   2026-12-11
// @tests       tests/types_test.go
// @requirement SDKL-JSON-001
// @requirement SDKL-JSON-002
// @requirement SDKL-JSON-003

func allDigits(text string) bool {
	for i := 0; i < len(text); i++ {
		if text[i] < '0' || text[i] > '9' {
			return false
		}
	}
	return text != ""
}

func digits(text string) int {
	value := 0
	for i := 0; i < len(text); i++ {
		value = value*10 + int(text[i]-'0')
	}
	return value
}

// validFullDate checks YYYY-MM-DD: month 01-12, day 01 to the last day of that month (leap years included).
func validFullDate(text string) bool {
	if len(text) != 10 || text[4] != '-' || text[7] != '-' {
		return false
	}
	year, month, day := text[:4], text[5:7], text[8:]
	if !allDigits(year) || !allDigits(month) || !allDigits(day) {
		return false
	}
	y, m, d := digits(year), digits(month), digits(day)
	if m < 1 || m > 12 || d < 1 {
		return false
	}
	last := [...]int{31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31}[m-1]
	if m == 2 && (y%4 == 0 && y%100 != 0 || y%400 == 0) {
		last = 29
	}
	return d <= last
}

// validFullTime checks hh:mm:ss, an optional fraction and the offset: Z, z or +-hh:mm.
func validFullTime(text string) bool {
	if len(text) < 9 || text[2] != ':' || text[5] != ':' {
		return false
	}
	hour, minute, second := text[:2], text[3:5], text[6:8]
	if !allDigits(hour) || !allDigits(minute) || !allDigits(second) || digits(hour) > 23 || digits(minute) > 59 || digits(second) > 60 {
		return false
	}
	rest := text[8:]
	if rest[0] == '.' {
		end := 1
		for end < len(rest) && rest[end] >= '0' && rest[end] <= '9' {
			end++
		}
		if end == 1 {
			return false
		}
		rest = rest[end:]
	}
	switch {
	case rest == "Z" || rest == "z":
		return true
	case len(rest) == 6 && (rest[0] == '+' || rest[0] == '-') && rest[3] == ':':
		return allDigits(rest[1:3]) && allDigits(rest[4:]) && digits(rest[1:3]) <= 23 && digits(rest[4:]) <= 59
	}
	return false
}

// AsDateTime accepts an RFC 3339 date-time string and keeps it exactly as received.
func AsDateTime(value any, path string) (string, error) {
	if text, ok := value.(string); ok && len(text) > 11 && (text[10] == 'T' || text[10] == 't') && validFullDate(text[:10]) && validFullTime(text[11:]) {
		return text, nil
	}
	return "", mismatch(path, "an RFC 3339 date-time", value)
}

// AsDate accepts an RFC 3339 full-date (YYYY-MM-DD) string and keeps it exactly as received.
func AsDate(value any, path string) (string, error) {
	if text, ok := value.(string); ok && validFullDate(text) {
		return text, nil
	}
	return "", mismatch(path, "an RFC 3339 date", value)
}

// AsUUID accepts a UUID in the 8-4-4-4-12 hexadecimal form, either case, and keeps it exactly as received.
func AsUUID(value any, path string) (string, error) {
	if text, ok := value.(string); ok && len(text) == 36 {
		valid := true
		for i := 0; i < len(text) && valid; i++ {
			c := text[i]
			if i == 8 || i == 13 || i == 18 || i == 23 {
				valid = c == '-'
			} else {
				valid = c >= '0' && c <= '9' || c >= 'a' && c <= 'f' || c >= 'A' && c <= 'F'
			}
		}
		if valid {
			return text, nil
		}
	}
	return "", mismatch(path, "a UUID", value)
}

// AsBytes accepts a base64 string (standard alphabet; padding optional, but nothing else: no URL-safe characters,
// no whitespace). It is a non-nil slice, empty for "".
func AsBytes(value any, path string) ([]byte, error) {
	if text, ok := value.(string); ok {
		body := strings.TrimRight(text, "=")
		padding := len(text) - len(body)
		valid := padding <= 2 && len(body)%4 != 1 && (padding == 0 || (len(body)+padding)%4 == 0)
		for i := 0; i < len(body) && valid; i++ {
			c := body[i]
			valid = c >= 'A' && c <= 'Z' || c >= 'a' && c <= 'z' || c >= '0' && c <= '9' || c == '+' || c == '/'
		}
		if valid {
			if decoded, err := base64.RawStdEncoding.DecodeString(body); err == nil {
				if decoded == nil {
					decoded = []byte{}
				}
				return decoded, nil
			}
		}
	}
	return nil, mismatch(path, "base64 bytes", value)
}

// EncodeBytes is the JSON form of bytes: a base64 string with padding.
func EncodeBytes(data []byte) any {
	return base64.StdEncoding.EncodeToString(data)
}

// AsUnknown accepts any JSON value, null included, and keeps it as parsed.
func AsUnknown(value any, path string) (any, error) {
	return value, nil
}

// NotNull is item that rejects null: a field of an unknown type is not nullable unless the definition says so.
func NotNull[T any](item Decoder[T]) Decoder[T] {
	return func(value any, path string) (T, error) {
		if value == nil {
			var zero T
			return zero, mismatch(path, "a value", value)
		}
		return item(value, path)
	}
}

// ToPointer decodes with item and holds the result by pointer, for a field that closes a cycle of types.
func ToPointer[T any](item Decoder[T]) Decoder[*T] {
	return func(value any, path string) (*T, error) {
		decoded, err := item(value, path)
		if err != nil {
			return nil, err
		}
		return &decoded, nil
	}
}

// HasKeys reports whether object has every one of names as a key (the value may be null). A oneOf reads an object
// as the first object variant whose required fields it has.
func HasKeys(object map[string]any, names ...string) bool {
	for _, name := range names {
		if _, ok := object[name]; !ok {
			return false
		}
	}
	return true
}

// @end
