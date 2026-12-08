// @requirement SDKL-HTTP-007
package sdkruntime

import (
	"errors"
	"testing"
)

type formModel map[string]any

func (m formModel) ToJSON() map[string]any { return map[string]any(m) }

func TestFormSortsFieldsRepeatsListsAndLeavesOutAbsentAndNullFields(t *testing.T) {
	body, contentType, err := EncodeForm(formModel{"scope": []any{"read", "write"}, "grant_type": "client_credentials", "note": Unset, "gone": nil, "client_id": "app 1"})

	if err != nil || contentType != FormType || string(body) != "client_id=app+1&grant_type=client_credentials&scope=read&scope=write" {
		t.Fatalf("%q %q %v", body, contentType, err)
	}
}

func TestFormPercentEncodesLikeAQueryAndWritesNumbersAndBoolsAsText(t *testing.T) {
	body, _, err := EncodeForm(map[string]any{"a": "a&b=c~d ü", "n": int64(3600), "big": int64(9223372036854775807), "on": true, "off": false, "ratio": 0.5})

	want := "a=a%26b%3Dc%7Ed+%C3%BC&big=9223372036854775807&n=3600&off=false&on=true&ratio=0.5"
	if err != nil || string(body) != want {
		t.Fatalf("%q %v", body, err)
	}
}

func TestFormRefusesWhatIsNotAnObjectAndNestedValues(t *testing.T) {
	for _, value := range []any{"x", []any{1}, map[string]any{"nested": map[string]any{"a": 1}}, map[string]any{"nested": []any{[]any{1}}}} {
		_, _, err := EncodeForm(value)
		var argument *ArgumentError
		if !errors.As(err, &argument) {
			t.Errorf("%v: got %v", value, err)
		}
	}
}
