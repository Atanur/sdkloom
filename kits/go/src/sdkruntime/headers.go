// sdkloom Go kit: typed response headers.
package sdkruntime

import (
	"strconv"
)

// @block       http.response-headers
// @summary     Reads a response header an operation declares: matched case-insensitively, converted to the declared type (string, integer, number, bool or decimal), absent when an optional one is not sent; a required header that is missing or does not convert is a DecodeError.
// @versions    >=1.18
// @source      [1] https://www.rfc-editor.org/rfc/rfc9110#section-5.1
// @quote       [1] "Field names are case-insensitive"
// @retrieved   2026-12-08
// @tests       tests/headers_test.go
// @requirement SDKL-HTTP-012

// ReadHeader returns the header named wire converted by parse. A header the response lacks is an unset Opt when
// optional, a DecodeError otherwise.
func ReadHeader[T any](response Response, wire string, optional bool, parse func(text, path string) (T, error)) (Opt[T], error) {
	text := response.Header(wire)
	if text == nil {
		if optional {
			return Opt[T]{}, nil
		}
		return Opt[T]{}, &DecodeError{Path: "header " + wire, Message: "the response has no such header"}
	}
	value, err := parse(*text, "header "+wire)
	if err != nil {
		return Opt[T]{}, err
	}
	return Opt[T]{Value: value, Set: true}, nil
}

// ParseText is a header's text as it is.
func ParseText(text, path string) (string, error) {
	return text, nil
}

// ParseInteger reads a whole number that fits 64 bits.
func ParseInteger(text, path string) (int64, error) {
	parsed, err := strconv.ParseInt(text, 10, 64)
	if err != nil {
		return 0, mismatch(path, "an integer", text)
	}
	return parsed, nil
}

// ParseNumber reads a number.
func ParseNumber(text, path string) (float64, error) {
	parsed, err := strconv.ParseFloat(text, 64)
	if err != nil {
		return 0, mismatch(path, "a number", text)
	}
	return parsed, nil
}

// ParseBool reads true or false.
func ParseBool(text, path string) (bool, error) {
	switch text {
	case "true":
		return true, nil
	case "false":
		return false, nil
	}
	return false, mismatch(path, "true or false", text)
}

// ParseDecimal reads a decimal such as 10.50.
func ParseDecimal(text, path string) (Decimal, error) {
	return AsDecimal(text, path)
}

// @end
