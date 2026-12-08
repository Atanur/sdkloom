// sdkloom Go kit: application/x-www-form-urlencoded request bodies.
package sdkruntime

import (
	"sort"
	"strings"
)

// @block       http.form
// @summary     Encodes a model as an application/x-www-form-urlencoded body: fields under their wire names sorted by name, each as name=value percent-encoded like a query string, a list repeating its name, absent and null fields left out.
// @versions    >=1.18
// @source      [1] https://url.spec.whatwg.org/#concept-urlencoded-serializer
// @quote       [1] "The application/x-www-form-urlencoded serializer, given tuples (a list of name-value tuples) and encoding (an encoding) with default UTF-8, runs these steps."
// @source      [2] https://pkg.go.dev/net/url
// @quote       [2] "QueryEscape escapes the string so it can be safely placed inside a URL query."
// @retrieved   2026-12-08
// @tests       tests/form_test.go
// @requirement SDKL-HTTP-007

// FormType is the Content-Type of a form body.
const FormType = "application/x-www-form-urlencoded"

// EncodeForm writes a model (or the map of its JSON form) as a form body and returns it with its Content-Type.
func EncodeForm(value any) ([]byte, string, error) {
	plain, ok := ToPlain(value).(map[string]any)
	if !ok {
		return nil, "", &ArgumentError{Message: "a form body must be an object"}
	}
	names := make([]string, 0, len(plain))
	for name := range plain {
		names = append(names, name)
	}
	sort.Strings(names)
	var pairs []string
	for _, name := range names {
		for _, item := range queryItems(plain[name]) {
			switch item.(type) {
			case map[string]any, []any:
				return nil, "", &ArgumentError{Message: "form field " + name + " must be text, a number, a bool or a list of them"}
			}
			pairs = append(pairs, Form(name)+"="+Form(Scalar(item)))
		}
	}
	return []byte(strings.Join(pairs, "&")), FormType, nil
}

// @end
