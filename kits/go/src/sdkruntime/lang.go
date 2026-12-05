// sdkloom Go kit: JavaScript semantics that transpiled middleware relies on.
package sdkruntime

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"math"
	"reflect"
	"regexp"
	"strconv"
	"strings"
)

// @block       lang.js
// @summary     String(value), Number(text), btoa(text), ===, /, **, the % remainder, error.message and JSON field reads with JavaScript's results, so transpiled middleware behaves like its TypeScript source.
// @versions    >=1.18
// @source      [1] https://tc39.es/ecma262/multipage/ecmascript-data-types-and-values.html#sec-numeric-types-number-tostring
// @quote       [1] "The abstract operation Number::toString takes arguments x (a Number) and radix (an integer in the inclusive interval from 2 to 36) and returns a String."
// @source      [2] https://pkg.go.dev/strconv
// @quote       [2] "The special precision -1 uses the smallest number of digits necessary such that ParseFloat will return f exactly."
// @source      [3] https://tc39.es/ecma262/multipage/ecmascript-data-types-and-values.html#sec-numeric-types-number-remainder
// @quote       [3] "The sign of the result is the sign of the dividend."
// @source      [4] https://developer.mozilla.org/en-US/docs/Web/API/Window/btoa
// @quote       [4] "The string contained a character that did not fit in a single byte."
// @retrieved   2026-12-05
// @tests       tests/lang_test.go
// @requirement SDKL-XPILE-001

// JsNumberString writes a float64 as JavaScript's String(number) does: shortest digits, plain between 1e-7 and 1e21.
func JsNumberString(value float64) string {
	switch {
	case math.IsNaN(value):
		return "NaN"
	case math.IsInf(value, 1):
		return "Infinity"
	case math.IsInf(value, -1):
		return "-Infinity"
	case value == 0:
		return "0"
	}
	sign := ""
	if value < 0 {
		sign, value = "-", -value
	}
	scientific := strconv.FormatFloat(value, 'e', -1, 64)
	mark := strings.IndexByte(scientific, 'e')
	digits := strings.Replace(scientific[:mark], ".", "", 1)
	exponent, _ := strconv.Atoi(scientific[mark+1:])
	if value >= 1e21 || value < 1e-6 {
		mantissa := digits[:1]
		if len(digits) > 1 {
			mantissa += "." + digits[1:]
		}
		if exponent >= 0 {
			return sign + mantissa + "e+" + strconv.Itoa(exponent)
		}
		return sign + mantissa + "e-" + strconv.Itoa(-exponent)
	}
	point := exponent + 1
	if point <= 0 {
		return sign + "0." + strings.Repeat("0", -point) + digits
	}
	if point >= len(digits) {
		return sign + digits + strings.Repeat("0", point-len(digits))
	}
	return sign + digits[:point] + "." + digits[point:]
}

// JsStr is String(value). Absent values (nil) become "null", lists join with commas.
func JsStr(value any) string {
	switch v := value.(type) {
	case nil:
		return "null"
	case bool:
		if v {
			return "true"
		}
		return "false"
	case string:
		return v
	case *string:
		if v == nil {
			return "null"
		}
		return *v
	case Decimal:
		return plainNumber(string(v))
	case int:
		return strconv.Itoa(v)
	case int64:
		return strconv.FormatInt(v, 10)
	case int32:
		return strconv.FormatInt(int64(v), 10)
	case float64:
		return JsNumberString(v)
	case float32:
		return JsNumberString(float64(v))
	case json.Number:
		if parsed, err := strconv.ParseInt(v.String(), 10, 64); err == nil {
			return strconv.FormatInt(parsed, 10)
		}
		parsed, _ := v.Float64()
		return JsNumberString(parsed)
	case []any:
		parts := make([]string, len(v))
		for i, item := range v {
			if item != nil {
				parts[i] = JsStr(item)
			}
		}
		return strings.Join(parts, ",")
	default:
		return "[object Object]"
	}
}

var (
	hexText     = regexp.MustCompile(`^0[xX][0-9a-fA-F]+$`)
	decimalForm = regexp.MustCompile(`^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$`)
)

// jsSpace is what String.prototype.trim removes: white space and line terminators, including no-break space and BOM.
func jsSpace(r rune) bool {
	switch r {
	case '\t', '\n', '\v', '\f', '\r', ' ', 0xA0, 0x1680, 0x2028, 0x2029, 0x202F, 0x205F, 0x3000, 0xFEFF:
		return true
	}
	return r >= 0x2000 && r <= 0x200A
}

// JsNumber is Number(text): trimmed, "" is 0, hex is allowed, anything else is NaN.
func JsNumber(text any) float64 {
	trimmed := strings.TrimFunc(JsStr(text), jsSpace)
	switch {
	case trimmed == "":
		return 0
	case hexText.MatchString(trimmed):
		parsed, err := strconv.ParseUint(trimmed[2:], 16, 64)
		if err != nil {
			return math.Inf(1)
		}
		return float64(parsed)
	case trimmed == "Infinity" || trimmed == "+Infinity":
		return math.Inf(1)
	case trimmed == "-Infinity":
		return math.Inf(-1)
	case !decimalForm.MatchString(trimmed):
		return math.NaN()
	}
	parsed, err := strconv.ParseFloat(trimmed, 64)
	if err != nil && !errors.Is(err, strconv.ErrRange) {
		return math.NaN()
	}
	return parsed
}

// JsMod is a % b for integers: the result takes the sign of the dividend. Division by zero is an error in Go, NaN in JavaScript.
func JsMod(left, right int64) float64 {
	if right == 0 {
		return math.NaN()
	}
	return float64(left % right)
}

// JsModFloat is a % b for numbers.
func JsModFloat(left, right float64) float64 {
	return math.Mod(left, right)
}

// JsBtoa is btoa(text): Base64 of a string whose characters each fit in one byte.
func JsBtoa(text string) (string, error) {
	bytes := make([]byte, 0, len(text))
	for _, r := range text {
		if r > 0xFF {
			return "", errors.New("InvalidCharacterError: the string contains a character that does not fit in a single byte")
		}
		bytes = append(bytes, byte(r))
	}
	return base64.StdEncoding.EncodeToString(bytes), nil
}

// JsSame is left === right on JSON values: booleans never equal numbers, numbers compare by value, nil equals nil.
func JsSame(left, right any) bool {
	leftNumber, leftIsNumber := numeric(left)
	rightNumber, rightIsNumber := numeric(right)
	if leftIsNumber || rightIsNumber {
		return leftIsNumber && rightIsNumber && leftNumber == rightNumber
	}
	if left == nil || right == nil {
		return left == nil && right == nil
	}
	leftText, leftIsText := left.(string)
	rightText, rightIsText := right.(string)
	if leftIsText || rightIsText {
		return leftIsText && rightIsText && leftText == rightText
	}
	leftFlag, leftIsFlag := left.(bool)
	rightFlag, rightIsFlag := right.(bool)
	if leftIsFlag || rightIsFlag {
		return leftIsFlag && rightIsFlag && leftFlag == rightFlag
	}
	return reflect.ValueOf(left).Kind() == reflect.ValueOf(right).Kind() && reflect.DeepEqual(left, right)
}

func numeric(value any) (float64, bool) {
	switch v := value.(type) {
	case int:
		return float64(v), true
	case int64:
		return float64(v), true
	case float64:
		return v, true
	case json.Number:
		parsed, err := v.Float64()
		return parsed, err == nil
	}
	return 0, false
}

// JsDiv is left / right with IEEE results.
func JsDiv(left, right float64) float64 {
	return left / right
}

// JsPow is base ** exponent as JavaScript computes it.
func JsPow(base, exponent float64) float64 {
	if math.IsNaN(exponent) || (math.Abs(base) == 1 && math.IsInf(exponent, 0)) {
		return math.NaN()
	}
	return math.Pow(base, exponent)
}

// JsGet is value.name for a JSON value: a missing field is nil; reading from null fails like JavaScript.
func JsGet(value any, name string) (any, error) {
	if value == nil {
		return nil, errors.New("TypeError: Cannot read properties of null (reading '" + name + "')")
	}
	if object, ok := value.(map[string]any); ok {
		return object[name], nil
	}
	return nil, nil
}

// JsMessage is error.message.
func JsMessage(err error) string {
	return err.Error()
}

// @end
