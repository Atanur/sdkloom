// sdkloom Go kit: decoding and encoding JSON values.
package sdkruntime

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"regexp"
	"sort"
	"strconv"
	"strings"
)

// @block       models.decode
// @summary     Checks decoded JSON against the expected type; keeps object fields and enum values it does not know. Absent optional fields are unset, null is nil. Numbers stay exact until a type is chosen. Null for an optional field that cannot be null reads as absent: many servers send null for a field they leave out.
// @versions    >=1.18
// @source      [1] https://www.rfc-editor.org/rfc/rfc8259#section-4
// @quote       [1] "An object structure is represented as a pair of curly brackets surrounding zero or more name/value pairs (or members)."
// @source      [2] https://pkg.go.dev/encoding/json
// @quote       [2] "UseNumber causes the Decoder to unmarshal a number into an interface value as a Number instead of as a float64."
// @retrieved   2026-12-05
// @tests       tests/json_test.go
// @requirement SDKL-JSON-001
// @requirement SDKL-JSON-002
// @requirement SDKL-JSON-003

// Opt holds a value that may be absent, e.g. an optional field or parameter. The zero value is absent.
type Opt[T any] struct {
	Value T
	Set   bool
}

// ModelField is one field of a model for FormatModel.
type ModelField struct {
	Name  string
	Value string
}

// ShownField is a field shown as %v shows it.
func ShownField(name string, value any) ModelField {
	return ModelField{Name: name, Value: fmt.Sprintf("%v", value)}
}

// SecretField is a field that holds a secret: it shows as [REDACTED] whatever it holds.
func SecretField(name string) ModelField {
	return ModelField{Name: name, Value: Redacted}
}

// OptSecretField is an optional secret: [REDACTED] when set, "unset" when absent.
func OptSecretField(name string, set bool) ModelField {
	if !set {
		return ModelField{Name: name, Value: "unset"}
	}
	return SecretField(name)
}

// FormatModel writes a model as Name{Field:value ...}, the form %+v gives, with its secrets redacted. Generated
// models whose fields hold t.secret() values use it for String and GoString, so no verb prints a secret.
func FormatModel(name string, fields ...ModelField) string {
	parts := make([]string, len(fields))
	for i, item := range fields {
		parts[i] = item.Name + ":" + item.Value
	}
	return name + "{" + strings.Join(parts, " ") + "}"
}

// Some is a present value.
func Some[T any](value T) Opt[T] {
	return Opt[T]{Value: value, Set: true}
}

// Get returns the value and whether it is present.
func (o Opt[T]) Get() (T, bool) {
	return o.Value, o.Set
}

// Or returns the value, or fallback when absent.
func (o Opt[T]) Or(fallback T) T {
	if o.Set {
		return o.Value
	}
	return fallback
}

// Ptr returns a pointer to value, for nullable fields.
func Ptr[T any](value T) *T {
	return &value
}

// Decimal is an exact decimal number in plain notation, e.g. "10.50". It travels as a JSON string.
type Decimal string

// DecodeError reports where a JSON value did not match the expected type, e.g. "$.items[0].amount".
type DecodeError struct {
	Path    string
	Message string
}

func (e *DecodeError) Error() string {
	return e.Path + ": " + e.Message
}

// Decoder turns a parsed JSON value at path into T.
type Decoder[T any] func(value any, path string) (T, error)

// ParseJSON parses JSON with exact numbers (json.Number).
func ParseJSON(data []byte) (any, error) {
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.UseNumber()
	var value any
	if err := decoder.Decode(&value); err != nil {
		return nil, err
	}
	// Only whitespace may follow; More() would accept a stray ] or }.
	if _, err := decoder.Token(); err != io.EOF {
		return nil, fmt.Errorf("invalid JSON: more than one value")
	}
	return value, nil
}

func describe(value any) string {
	switch v := value.(type) {
	case nil:
		return "null"
	case bool:
		if v {
			return "boolean true"
		}
		return "boolean false"
	case string:
		quoted, _ := json.Marshal(v)
		return "string " + string(quoted)
	case json.Number:
		return "number " + v.String()
	case float64:
		return "number " + JsStr(v)
	case []any:
		return "array"
	default:
		return "object"
	}
}

func mismatch(path, expected string, value any) error {
	return &DecodeError{Path: path, Message: "expected " + expected + ", got " + describe(value)}
}

// JSONKind is what JSON calls a parsed value: "string", "number", "boolean", "array", "object", "null" or "other".
// A oneOf is read by it.
func JSONKind(value any) string {
	switch value.(type) {
	case nil:
		return "null"
	case string:
		return "string"
	case bool:
		return "boolean"
	case json.Number, float64:
		return "number"
	case []any:
		return "array"
	case map[string]any:
		return "object"
	default:
		return "other"
	}
}

// OneOfMismatch is the error for a oneOf value that is null: a value of a kind no variant has is an unknown value, not an error.
func OneOfMismatch(path string, kinds []string, value any) error {
	return mismatch(path, "a value of one of these JSON kinds: "+strings.Join(kinds, ", "), value)
}

// AsObject accepts a JSON object.
func AsObject(value any, path string) (map[string]any, error) {
	if object, ok := value.(map[string]any); ok {
		return object, nil
	}
	return nil, mismatch(path, "an object", value)
}

// AsString accepts a JSON string.
func AsString(value any, path string) (string, error) {
	if text, ok := value.(string); ok {
		return text, nil
	}
	return "", mismatch(path, "a string", value)
}

// AsEnum accepts any string, so a value the server adds later does not break the SDK.
func AsEnum(known ...string) Decoder[string] {
	return func(value any, path string) (string, error) {
		if text, ok := value.(string); ok {
			return text, nil
		}
		return "", mismatch(path, "one of "+strings.Join(known, ", "), value)
	}
}

// AsBoolean accepts true or false.
func AsBoolean(value any, path string) (bool, error) {
	if flag, ok := value.(bool); ok {
		return flag, nil
	}
	return false, mismatch(path, "a boolean", value)
}

func number(value any) (float64, bool) {
	switch v := value.(type) {
	case json.Number:
		parsed, err := v.Float64()
		return parsed, err == nil
	case float64:
		return v, true
	case int64:
		return float64(v), true
	case int:
		return float64(v), true
	default:
		return 0, false
	}
}

// AsNumber accepts any JSON number.
func AsNumber(value any, path string) (float64, error) {
	if parsed, ok := number(value); ok {
		return parsed, nil
	}
	return 0, mismatch(path, "a number", value)
}

// AsInteger accepts a JSON number without a fraction (2.0 included) that fits in 64 bits.
func AsInteger(value any, path string) (int64, error) {
	if text, ok := value.(json.Number); ok {
		if parsed, err := strconv.ParseInt(text.String(), 10, 64); err == nil {
			return parsed, nil
		}
	}
	if parsed, ok := number(value); ok && parsed == math.Trunc(parsed) && math.Abs(parsed) < 1<<63 {
		return int64(parsed), nil
	}
	return 0, mismatch(path, "an integer", value)
}

var decimalText = regexp.MustCompile(`^-?\d+(\.\d+)?$`)

// AsDecimal accepts a decimal string ("10.50") or a JSON number, and keeps every digit.
func AsDecimal(value any, path string) (Decimal, error) {
	switch v := value.(type) {
	case string:
		if decimalText.MatchString(v) {
			return Decimal(v), nil
		}
	case json.Number:
		return Decimal(plainNumber(v.String())), nil
	case float64:
		return Decimal(JsStr(v)), nil
	}
	return "", mismatch(path, "a decimal", value)
}

// plainNumber writes "1E+3" as "1000" and "1.5e-2" as "0.015", digit for digit.
func plainNumber(text string) string {
	mantissa, exponent := text, 0
	if index := strings.IndexAny(text, "eE"); index >= 0 {
		mantissa = text[:index]
		exponent, _ = strconv.Atoi(text[index+1:])
	}
	negative := strings.HasPrefix(mantissa, "-")
	mantissa = strings.TrimPrefix(mantissa, "-")
	whole, fraction := mantissa, ""
	if index := strings.IndexByte(mantissa, '.'); index >= 0 {
		whole, fraction = mantissa[:index], mantissa[index+1:]
	}
	digits := whole + fraction
	point := len(whole) + exponent
	for point <= 0 {
		digits = "0" + digits
		point++
	}
	for point > len(digits) {
		digits += "0"
	}
	result := strings.TrimLeft(digits[:point], "0")
	if result == "" {
		result = "0"
	}
	if rest := digits[point:]; rest != "" {
		result += "." + rest
	}
	if negative && strings.Trim(result, "0.") != "" {
		result = "-" + result
	}
	return result
}

// AsList decodes a JSON array item by item.
func AsList[T any](item Decoder[T]) Decoder[[]T] {
	return func(value any, path string) ([]T, error) {
		values, ok := value.([]any)
		if !ok {
			return nil, mismatch(path, "an array", value)
		}
		result := make([]T, 0, len(values))
		for index, entry := range values {
			decoded, err := item(entry, path+"["+strconv.Itoa(index)+"]")
			if err != nil {
				return nil, err
			}
			result = append(result, decoded)
		}
		return result, nil
	}
}

// AsMap decodes a JSON object whose values all have one type.
func AsMap[T any](item Decoder[T]) Decoder[map[string]T] {
	return func(value any, path string) (map[string]T, error) {
		object, err := AsObject(value, path)
		if err != nil {
			return nil, err
		}
		result := make(map[string]T, len(object))
		for key, entry := range object {
			decoded, err := item(entry, path+"."+key)
			if err != nil {
				return nil, err
			}
			result[key] = decoded
		}
		return result, nil
	}
}

// Nullable decodes null as nil and anything else with item.
func Nullable[T any](item Decoder[T]) Decoder[*T] {
	return func(value any, path string) (*T, error) {
		if value == nil {
			return nil, nil
		}
		decoded, err := item(value, path)
		if err != nil {
			return nil, err
		}
		return &decoded, nil
	}
}

// Required reads a field that must be present.
func Required[T any](object map[string]any, name, path string, decode Decoder[T]) (T, error) {
	value, ok := object[name]
	if !ok {
		var zero T
		return zero, &DecodeError{Path: path + "." + name, Message: "is required"}
	}
	return decode(value, path+"."+name)
}

// Optional reads a field that may be absent. Many servers send null for a field they leave out: null that the decoder
// does not accept (the field cannot be null) reads as absent.
func Optional[T any](object map[string]any, name, path string, decode Decoder[T]) (Opt[T], error) {
	value, ok := object[name]
	if !ok {
		return Opt[T]{}, nil
	}
	if value == nil {
		if decoded, err := decode(nil, path+"."+name); err == nil {
			return Some(decoded), nil
		}
		return Opt[T]{}, nil
	}
	decoded, err := decode(value, path+"."+name)
	if err != nil {
		return Opt[T]{}, err
	}
	return Some(decoded), nil
}

// Extra returns the fields of object that are not in known, so they can be sent back unchanged.
func Extra(object map[string]any, known ...string) map[string]any {
	extra := map[string]any{}
	for key, value := range object {
		if !contains(known, key) {
			extra[key] = value
		}
	}
	return extra
}

func contains(list []string, value string) bool {
	for _, item := range list {
		if item == value {
			return true
		}
	}
	return false
}

// @end

// @block       models.encode
// @summary     Serializes a value as compact UTF-8 JSON: models use ToJSON(), decimals become strings, unset optional fields are left out, numbers are written like JavaScript.
// @versions    >=1.18
// @source      [1] https://pkg.go.dev/encoding/json
// @quote       [1] "SetEscapeHTML specifies whether problematic HTML characters should be escaped inside JSON quoted strings."
// @retrieved   2026-12-05
// @tests       tests/json_test.go
// @requirement SDKL-JSON-004

// JSONValue is implemented by every generated model: its JSON form, extra fields included.
type JSONValue interface {
	ToJSON() map[string]any
}

type absent struct{}

// Unset is what ToJSON writes for an optional field that is not set; EncodeJSON leaves it out.
var Unset any = absent{}

// ToPlain turns models and decimals into plain JSON data, leaving out unset fields.
func ToPlain(value any) any {
	switch v := value.(type) {
	case nil:
		return nil
	case JSONValue:
		return ToPlain(v.ToJSON())
	case Decimal:
		return string(v)
	case map[string]any:
		plain := make(map[string]any, len(v))
		for key, item := range v {
			if _, skip := item.(absent); !skip {
				plain[key] = ToPlain(item)
			}
		}
		return plain
	case []any:
		plain := make([]any, len(v))
		for i, item := range v {
			plain[i] = ToPlain(item)
		}
		return plain
	default:
		return v
	}
}

// Plain is the JSON form of a value that needs no conversion (strings, numbers, booleans, models).
func Plain[T any](value T) any {
	return value
}

// EncodeList is the JSON form of a list.
func EncodeList[T any](items []T, encode func(T) any) []any {
	if items == nil {
		return []any{}
	}
	result := make([]any, len(items))
	for i, item := range items {
		result[i] = encode(item)
	}
	return result
}

// EncodeMap is the JSON form of a map.
func EncodeMap[T any](entries map[string]T, encode func(T) any) map[string]any {
	result := make(map[string]any, len(entries))
	for key, item := range entries {
		result[key] = encode(item)
	}
	return result
}

// EncodeNullable is the JSON form of a nullable value: null for nil.
func EncodeNullable[T any](value *T, encode func(T) any) any {
	if value == nil {
		return nil
	}
	return encode(*value)
}

// OptValue is an optional value as a parameter or config value: nil when absent.
func OptValue[T any](value Opt[T]) any {
	if !value.Set {
		return nil
	}
	return value.Value
}

// OptEncode is an optional value as JSON data: nil when absent.
func OptEncode[T any](value Opt[T], encode func(T) any) any {
	if !value.Set {
		return nil
	}
	return encode(value.Value)
}

// EncodeJSON writes compact JSON without HTML escaping; object keys are sorted.
func EncodeJSON(value any) ([]byte, error) {
	var buffer bytes.Buffer
	if err := writeJSON(&buffer, ToPlain(value)); err != nil {
		return nil, err
	}
	return buffer.Bytes(), nil
}

func writeString(buffer *bytes.Buffer, text string) error {
	encoder := json.NewEncoder(buffer)
	encoder.SetEscapeHTML(false)
	if err := encoder.Encode(text); err != nil {
		return err
	}
	// Encode ends with a newline.
	buffer.Truncate(buffer.Len() - 1)
	return nil
}

func writeJSON(buffer *bytes.Buffer, value any) error {
	switch v := value.(type) {
	case nil:
		buffer.WriteString("null")
	case bool:
		buffer.WriteString(strconv.FormatBool(v))
	case string:
		return writeString(buffer, v)
	case json.Number:
		buffer.WriteString(v.String())
	case int64:
		buffer.WriteString(strconv.FormatInt(v, 10))
	case int:
		buffer.WriteString(strconv.Itoa(v))
	case float64:
		if math.IsNaN(v) || math.IsInf(v, 0) {
			buffer.WriteString("null")
		} else {
			buffer.WriteString(JsStr(v))
		}
	case []any:
		return writeList(buffer, v)
	case map[string]any:
		return writeObject(buffer, v)
	default:
		return fmt.Errorf("cannot encode %T as JSON", value)
	}
	return nil
}

func writeList(buffer *bytes.Buffer, items []any) error {
	buffer.WriteByte('[')
	for i, item := range items {
		if i > 0 {
			buffer.WriteByte(',')
		}
		if err := writeJSON(buffer, item); err != nil {
			return err
		}
	}
	buffer.WriteByte(']')
	return nil
}

func writeObject(buffer *bytes.Buffer, object map[string]any) error {
	keys := make([]string, 0, len(object))
	for key := range object {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	buffer.WriteByte('{')
	for i, key := range keys {
		if i > 0 {
			buffer.WriteByte(',')
		}
		if err := writeString(buffer, key); err != nil {
			return err
		}
		buffer.WriteByte(':')
		if err := writeJSON(buffer, object[key]); err != nil {
			return err
		}
	}
	buffer.WriteByte('}')
	return nil
}

// @end
