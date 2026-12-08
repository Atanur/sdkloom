// @requirement SDKL-HTTP-012
package sdkruntime

import (
	"errors"
	"testing"
)

func headerResponse(headers ...Header) Response {
	return Response{Status: 200, Headers: headers}
}

func TestReadHeaderConvertsTheTypeCaseInsensitively(t *testing.T) {
	response := headerResponse(Header{"ETag", `"v1"`}, Header{"X-RateLimit-Remaining", "41"}, Header{"x-ratio", "0.5"}, Header{"x-cached", "true"}, Header{"x-price", "10.50"})

	etag, err := ReadHeader(response, "etag", false, ParseText)
	remaining, err2 := ReadHeader(response, "X-RATELIMIT-REMAINING", true, ParseInteger)
	ratio, err3 := ReadHeader(response, "x-ratio", true, ParseNumber)
	cached, err4 := ReadHeader(response, "x-cached", true, ParseBool)
	price, err5 := ReadHeader(response, "x-price", true, ParseDecimal)

	if err != nil || err2 != nil || err3 != nil || err4 != nil || err5 != nil {
		t.Fatal(err, err2, err3, err4, err5)
	}
	if etag.Value != `"v1"` || remaining.Value != 41 || ratio.Value != 0.5 || !cached.Value || price.Value != Decimal("10.50") || !price.Set {
		t.Fatal(etag, remaining, ratio, cached, price)
	}
}

func TestReadHeaderLeavesAnAbsentOptionalHeaderUnsetAndFailsForARequiredOne(t *testing.T) {
	response := headerResponse()

	optional, err := ReadHeader(response, "x-left", true, ParseInteger)
	_, missing := ReadHeader(response, "x-left", false, ParseInteger)

	var decode *DecodeError
	if err != nil || optional.Set || !errors.As(missing, &decode) || decode.Path != "header x-left" {
		t.Fatal(optional, err, missing)
	}
}

func TestReadHeaderFailsForTextThatDoesNotConvert(t *testing.T) {
	for name, parse := range map[string]func() error{
		"integer": func() error { _, err := ParseInteger("many", "p"); return err },
		"number":  func() error { _, err := ParseNumber("fast", "p"); return err },
		"bool":    func() error { _, err := ParseBool("yes", "p"); return err },
		"decimal": func() error { _, err := ParseDecimal("ten", "p"); return err },
	} {
		var decode *DecodeError
		if err := parse(); !errors.As(err, &decode) {
			t.Errorf("%s: %v", name, err)
		}
	}
}
