// sdkloom Go kit: JavaScript semantics that transpiled middleware relies on.
package sdkruntime

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"reflect"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"unicode/utf16"
)

// @block       lang.js
// @summary     String(value), Number(text), btoa(text), ===, /, **, the % remainder, error.message and JSON field reads with JavaScript's results, so transpiled middleware behaves like its TypeScript source, and the string and array methods split, indexOf, slice, trim, case mapping, replace, join and toSorted (UTF-16 positions, JavaScript white space).
// @versions    >=1.18
// @source      [1] https://tc39.es/ecma262/multipage/ecmascript-data-types-and-values.html#sec-numeric-types-number-tostring
// @quote       [1] "The abstract operation Number::toString takes arguments x (a Number) and radix (an integer in the inclusive interval from 2 to 36) and returns a String."
// @source      [2] https://pkg.go.dev/strconv
// @quote       [2] "The special precision -1 uses the smallest number of digits necessary such that ParseFloat will return f exactly."
// @source      [3] https://tc39.es/ecma262/multipage/ecmascript-data-types-and-values.html#sec-numeric-types-number-remainder
// @quote       [3] "The sign of the result is the sign of the dividend."
// @source      [4] https://developer.mozilla.org/en-US/docs/Web/API/Window/btoa
// @quote       [4] "The string contained a character that did not fit in a single byte."
// @source      [5] https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/String/slice
// @quote       [5] "The slice() method of String values extracts a section of this string and returns it as a new string, without modifying the original string."
// @source      [6] https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/String/trim
// @quote       [6] "The trim() method of String values removes whitespace from both ends of this string and returns a new string, without modifying the original string."
// @source      [7] https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Array/toSorted
// @quote       [7] "The toSorted() method of Array instances is the copying version of the sort() method."
// @retrieved   2026-12-07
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
		return nil, errors.New("Cannot read properties of null (reading '" + name + "')")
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

// thrown carries an error through a panic, so transpiled middleware can throw and catch like JavaScript.
type thrown struct {
	err error
}

// Must returns value, or throws err: the panic is turned back into an error by Recover or caught by Caught.
func Must[T any](value T, err error) T {
	if err != nil {
		panic(thrown{err: err})
	}
	return value
}

// Throw is `throw new Error(message)`.
func Throw(message string) any {
	return thrown{err: errors.New(message)}
}

// Caught turns what a transpiled try caught back into an error.
func Caught(recovered any) error {
	switch v := recovered.(type) {
	case thrown:
		return v.err
	case error:
		return v
	default:
		return errors.New(JsStr(fmt.Sprint(v)))
	}
}

// Recover ends a transpiled middleware: whatever it threw becomes its error.
func Recover(err *error) {
	if recovered := recover(); recovered != nil {
		*err = Caught(recovered)
	}
}

func typeError(expected string, value any) error {
	return fmt.Errorf("TypeError: expected %s, got %s", expected, describe(value))
}

// ToInt64 reads a value that must be an integer (a config field, a JSON number).
func ToInt64(value any) int64 {
	switch v := value.(type) {
	case int64:
		return v
	case int:
		return int64(v)
	case json.Number:
		if parsed, err := v.Int64(); err == nil {
			return parsed
		}
	case float64:
		if v == math.Trunc(v) {
			return int64(v)
		}
	}
	panic(thrown{err: typeError("an integer", value)})
}

// ToFloat64 reads a value that must be a number.
func ToFloat64(value any) float64 {
	if parsed, ok := numeric(value); ok {
		return parsed
	}
	panic(thrown{err: typeError("a number", value)})
}

// ToStr reads a value that must be a string.
func ToStr(value any) string {
	if text, ok := value.(string); ok {
		return text
	}
	panic(thrown{err: typeError("a string", value)})
}

// ToBool reads a value that must be a boolean.
func ToBool(value any) bool {
	if flag, ok := value.(bool); ok {
		return flag
	}
	panic(thrown{err: typeError("a boolean", value)})
}

// ToMap reads a value that must be a JSON object.
func ToMap(value any) map[string]any {
	if object, ok := value.(map[string]any); ok {
		return object
	}
	panic(thrown{err: typeError("an object", value)})
}

// ToList reads a value that must be a JSON array.
func ToList(value any) []any {
	if list, ok := value.([]any); ok {
		return list
	}
	panic(thrown{err: typeError("an array", value)})
}

// ToRequest reads a value that must be a request.
func ToRequest(value any) Request {
	if request, ok := value.(Request); ok {
		return request
	}
	panic(thrown{err: typeError("a request", value)})
}

// ToResponse reads a value that must be a response.
func ToResponse(value any) Response {
	if response, ok := value.(Response); ok {
		return response
	}
	panic(thrown{err: typeError("a response", value)})
}

// ToAny returns value unchanged.
func ToAny(value any) any {
	return value
}

// FromPtr is a header value as transpiled middleware sees it: absent is nil.
func FromPtr(value *string) any {
	if value == nil {
		return nil
	}
	return *value
}

// Iterate is `for (const item of list)`.
func Iterate(value any) []any {
	if value == nil {
		panic(thrown{err: errors.New("TypeError: null is not iterable")})
	}
	return ToList(value)
}

// Number is an integer or a float, for Min and Max.
type Number interface {
	~int64 | ~float64
}

// Min is Math.min of two numbers.
func Min[T Number](a, b T) T {
	if b < a {
		return b
	}
	return a
}

// Max is Math.max of two numbers.
func Max[T Number](a, b T) T {
	if b > a {
		return b
	}
	return a
}

// AbsInt is Math.abs of an integer.
func AbsInt(value int64) int64 {
	if value < 0 {
		return -value
	}
	return value
}

// String and array methods. JavaScript counts string positions in UTF-16 code units, Go in bytes: positions are converted
// here, so an astral character (an emoji) counts as two, like in JavaScript.

func units(text string) []uint16 {
	return utf16.Encode([]rune(text))
}

// JsLength is text.length: the number of UTF-16 code units.
func JsLength(text string) int64 {
	return int64(len(units(text)))
}

// JsSplit is text.split(separator) with a separator that is not empty: every piece, also empty ones.
func JsSplit(text, separator string) []any {
	parts := strings.Split(text, separator)
	items := make([]any, len(parts))
	for i, part := range parts {
		items[i] = part
	}
	return items
}

// JsStartsWith is text.startsWith(prefix).
func JsStartsWith(text, prefix string) bool {
	return strings.HasPrefix(text, prefix)
}

// JsEndsWith is text.endsWith(suffix).
func JsEndsWith(text, suffix string) bool {
	return strings.HasSuffix(text, suffix)
}

// JsIncludes is text.includes(search).
func JsIncludes(text, search string) bool {
	return strings.Contains(text, search)
}

// JsIndexOf is text.indexOf(search): the position in UTF-16 code units of the first match, -1 without one.
func JsIndexOf(text, search string) int64 {
	at := strings.Index(text, search)
	if at < 0 {
		return -1
	}
	return JsLength(text[:at])
}

// JsSlice is text.slice(start, end): negative positions count from the end, both are kept inside the text.
func JsSlice(text string, start, end int64) string {
	all := units(text)
	size := int64(len(all))
	clamp := func(position int64) int64 {
		if position < 0 {
			if size+position < 0 {
				return 0
			}
			return size + position
		}
		if position > size {
			return size
		}
		return position
	}
	from, to := clamp(start), clamp(end)
	if from >= to {
		return ""
	}
	return string(utf16.Decode(all[from:to]))
}

// JsSliceFrom is text.slice(start).
func JsSliceFrom(text string, start int64) string {
	return JsSlice(text, start, JsLength(text))
}

// JsLower is text.toLowerCase().
func JsLower(text string) string {
	return strings.ToLower(text)
}

// JsUpper is text.toUpperCase().
func JsUpper(text string) string {
	return strings.ToUpper(text)
}

// JsTrim is text.trim().
func JsTrim(text string) string {
	return strings.TrimFunc(text, jsSpace)
}

// JsReplaceFirst is text.replace(search, replacement) with literal text: the first match only.
func JsReplaceFirst(text, search, replacement string) string {
	return strings.Replace(text, search, replacement, 1)
}

// JsReplaceAll is text.replaceAll(search, replacement) with literal text.
func JsReplaceAll(text, search, replacement string) string {
	return strings.ReplaceAll(text, search, replacement)
}

func stringItems(items []any) ([]string, error) {
	texts := make([]string, len(items))
	for i, item := range items {
		text, ok := item.(string)
		if !ok {
			return nil, typeError("a string", item)
		}
		texts[i] = text
	}
	return texts, nil
}

// JsJoin is items.join(separator) for an array of strings.
func JsJoin(items []any, separator string) (string, error) {
	texts, err := stringItems(items)
	if err != nil {
		return "", err
	}
	return strings.Join(texts, separator), nil
}

func lessUnits(left, right string) bool {
	a, b := units(left), units(right)
	for i := 0; i < len(a) && i < len(b); i++ {
		if a[i] != b[i] {
			return a[i] < b[i]
		}
	}
	return len(a) < len(b)
}

// JsSortStrings is items.toSorted() for strings: a new list in UTF-16 code unit order; anything else but a string fails.
func JsSortStrings(items []any) ([]any, error) {
	if _, err := stringItems(items); err != nil {
		return nil, err
	}
	sorted := append([]any(nil), items...)
	sort.SliceStable(sorted, func(i, j int) bool { return lessUnits(sorted[i].(string), sorted[j].(string)) })
	return sorted, nil
}

// JsSortNumbers is items.toSorted((a, b) => a - b), or (a, b) => b - a when descending: a new list; anything else but a number fails.
func JsSortNumbers(items []any, descending bool) ([]any, error) {
	numbers := make([]float64, len(items))
	for i, item := range items {
		number, ok := numeric(item)
		if !ok {
			return nil, typeError("a number", item)
		}
		numbers[i] = number
	}
	order := make([]int, len(items))
	for i := range order {
		order[i] = i
	}
	sort.SliceStable(order, func(i, j int) bool {
		if descending {
			return numbers[order[i]] > numbers[order[j]]
		}
		return numbers[order[i]] < numbers[order[j]]
	})
	sorted := make([]any, len(items))
	for i, at := range order {
		sorted[i] = items[at]
	}
	return sorted, nil
}

// @end

// @block       middleware.helpers
// @summary     RandomUUID makes a version 4 UUID from crypto/rand; the HMAC helpers sign UTF-8 text with a UTF-8 key, in hex or Base64.
// @versions    >=1.18
// @source      [1] https://pkg.go.dev/crypto/rand
// @quote       [1] "Package rand implements a cryptographically secure random number generator."
// @source      [2] https://www.rfc-editor.org/rfc/rfc9562#section-5.4
// @quote       [2] "UUIDv4 is meant for generating UUIDs from truly random or pseudorandom numbers."
// @retrieved   2026-12-06
// @tests       tests/lang_test.go
// @requirement SDKL-HELP-001

// RandomUUID is randomUUID(): a random version 4 UUID in lower case.
func RandomUUID() string {
	var bytes [16]byte
	if _, err := rand.Read(bytes[:]); err != nil {
		panic(err)
	}
	bytes[6] = bytes[6]&0x0f | 0x40
	bytes[8] = bytes[8]&0x3f | 0x80
	text := hex.EncodeToString(bytes[:])
	return text[:8] + "-" + text[8:12] + "-" + text[12:16] + "-" + text[16:20] + "-" + text[20:]
}

func hmacSha256(key, text string) []byte {
	mac := hmac.New(sha256.New, []byte(key))
	mac.Write([]byte(text))
	return mac.Sum(nil)
}

// HmacSha256Hex is hmacSha256Hex(key, text): HMAC-SHA256 of UTF-8 text with a UTF-8 key, in lower-case hex.
func HmacSha256Hex(key, text string) string {
	return hex.EncodeToString(hmacSha256(key, text))
}

// HmacSha256Base64 is hmacSha256Base64(key, text): HMAC-SHA256 of UTF-8 text with a UTF-8 key, in Base64.
func HmacSha256Base64(key, text string) string {
	return base64.StdEncoding.EncodeToString(hmacSha256(key, text))
}

// @end
