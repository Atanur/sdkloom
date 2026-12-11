// The Go dialect of the typed test translator: `go test` with the standard library only. Tests call the generated client
// and the <package>mock package; an error returned by the SDK is checked with errors.As, a value with the language's
// own decoder applied to JSON.
//
// Fact-forcing note (hook): imported by tests/translate.ts only; no data schema; instruction "hepsini çözelim".

import type { NamedType, TypeNode } from "@sdkloom/ir";
import type { Dialect, ErrorClass, Invocation } from "./typed.ts";

export interface GoTarget {
  /** The module path, e.g. "example.com/payments". */
  readonly module: string;
  /** The package name of the SDK, e.g. "payments"; its mock package is "<package>mock". */
  readonly packageName: string;
}

const KEYWORDS = new Set([
  "break", "case", "chan", "const", "continue", "default", "defer", "else", "fallthrough", "for", "func", "go", "goto", "if", "import",
  "interface", "map", "package", "range", "return", "select", "struct", "switch", "type", "var",
]);

/** Predeclared identifiers and the names of the helpers and imports of the generated file: a test local never takes them. */
const RESERVED = new Set([
  "any", "bool", "byte", "cap", "close", "complex", "copy", "delete", "error", "false", "float32", "float64", "int", "int32", "int64", "len", "make",
  "new", "nil", "panic", "print", "println", "recover", "string", "true", "uint", "uint8", "iota", "append", "rune", "uintptr",
  "t", "ctx", "client", "mock", "ok", "check", "errOf", "rejected", "decode", "parse", "plain", "obj", "arr", "spread", "jsonEqual", "at", "mapOf",
  "orElse", "thrown", "assertIs", "assertJSON", "assertBytes", "readAll", "io", "assertMatch", "assertTrue", "apiErr", "wire", "recoverTo", "show",
  "bytes", "context", "errors", "fmt", "json", "big", "reflect", "regexp", "testing", "strings", "sdkruntime",
]);

/** Go spells these as one word in capitals: userId → UserID. Matches packages/gen-go/src/names.ts. */
const INITIALISMS = new Set(["api", "id", "url", "uri", "http", "https", "json", "html", "ip", "sql", "uuid", "tls", "ttl"]);

function words(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .filter((word) => word !== "");
}

/** getPayment → GetPayment, user_id → UserID. Matches `exported` of gen-go. */
export function exported(name: string): string {
  const result = words(name)
    .map((word) => (INITIALISMS.has(word.toLowerCase()) ? word.toUpperCase() : word.charAt(0).toUpperCase() + word.slice(1)))
    .join("");
  return /^[0-9]/.test(result) ? `N${result}` : result;
}

function local(name: string): string {
  const parts = words(name);
  const result = parts.map((word, index) => (index === 0 ? word.charAt(0).toLowerCase() + word.slice(1) : INITIALISMS.has(word.toLowerCase()) ? word.toUpperCase() : word.charAt(0).toUpperCase() + word.slice(1))).join("");
  const safe = /^[0-9]/.test(result) ? `n${result}` : result;
  return KEYWORDS.has(safe) || RESERVED.has(safe) ? `${safe}_` : safe;
}

const str = (text: string): string => JSON.stringify(text);

const DECODERS: Readonly<Record<string, string>> = {
  string: "sdkruntime.AsString",
  secret: "sdkruntime.AsString",
  datetime: "sdkruntime.AsString",
  decimal: "sdkruntime.AsDecimal",
  int: "sdkruntime.AsInteger",
  number: "sdkruntime.AsNumber",
  bool: "sdkruntime.AsBoolean",
};

const GO_TYPES: Readonly<Record<string, string>> = { string: "string", secret: "string", datetime: "string", decimal: "sdkruntime.Decimal", int: "int64", number: "float64", bool: "bool", bytes: "[]byte" };

function decoderOf(type: TypeNode): string {
  switch (type.kind) {
    case "primitive":
      return DECODERS[type.name] ?? "nil";
    case "enum":
      return `sdkruntime.AsEnum(${type.values.map(str).join(", ")})`;
    case "list":
      return `sdkruntime.AsList(${decoderOf(type.item)})`;
    case "map":
      return `sdkruntime.AsMap(${decoderOf(type.value)})`;
    case "ref":
      return `payments.Decode${exported(type.name)}`;
    default:
      return "nil";
  }
}

function goTypeOf(type: TypeNode): string | undefined {
  switch (type.kind) {
    case "primitive":
      return GO_TYPES[type.name];
    case "enum":
      return "string";
    case "list": {
      const item = goTypeOf(type.item);
      return item === undefined ? undefined : `[]${item}`;
    }
    case "map": {
      const value = goTypeOf(type.value);
      return value === undefined ? undefined : `map[string]${value}`;
    }
    case "ref":
      return `payments.${exported(type.name)}`;
    default:
      return undefined;
  }
}

/** The Go type an error class is matched with: the declared error struct, or the kit's error pointer. */
function errorType(cls: ErrorClass): string {
  if (cls.kind === "declared") return `*payments.${exported(cls.name)}Error`;
  return cls.kind === "api" ? "*sdkruntime.APIError" : cls.kind === "decode" ? "*sdkruntime.DecodeError" : "*sdkruntime.TransportError";
}

const HELPERS = `var ctx = context.Background()

// recoverTo turns a panic of a test (a failed call, a failed decode) into a failure of that test alone.
func recoverTo(t *testing.T) {
	if failure := recover(); failure != nil {
		t.Fatalf("%v", failure)
	}
}

func ok[T any](value T, err error) T {
	if err != nil {
		panic(err)
	}
	return value
}

func check(err error) {
	if err != nil {
		panic(err)
	}
}

func errOf[T any](_ T, err error) error {
	return err
}

func rejected(err error) error {
	if err == nil {
		panic("expected the call to fail")
	}
	return err
}

func decode[T any](decoder func(any, string) (T, error), value any) T {
	result, err := decoder(value, "$")
	if err != nil {
		panic(err)
	}
	return result
}

func parse(text string) any {
	value, err := sdkruntime.ParseJSON([]byte(text))
	if err != nil {
		panic(err)
	}
	return value
}

// wire turns a value of the SDK into plain JSON data: unset optionals and nil pointers are null, numbers are json.Number.
func wire(value any) any {
	switch v := sdkruntime.ToPlain(value).(type) {
	case nil, bool, string, json.Number:
		return v
	default:
		reflected := reflect.ValueOf(v)
		switch reflected.Kind() {
		case reflect.Ptr, reflect.Interface:
			if reflected.IsNil() {
				return nil
			}
			return wire(reflected.Elem().Interface())
		case reflect.Bool:
			return reflected.Bool()
		case reflect.String:
			return reflected.String()
		case reflect.Int, reflect.Int8, reflect.Int16, reflect.Int32, reflect.Int64:
			return json.Number(fmt.Sprint(reflected.Int()))
		case reflect.Uint, reflect.Uint8, reflect.Uint16, reflect.Uint32, reflect.Uint64:
			return json.Number(fmt.Sprint(reflected.Uint()))
		case reflect.Float32, reflect.Float64:
			return json.Number(sdkruntime.JsStr(reflected.Float()))
		case reflect.Slice, reflect.Array:
			items := make([]any, reflected.Len())
			for i := range items {
				items[i] = wire(reflected.Index(i).Interface())
			}
			return items
		case reflect.Map:
			entries := map[string]any{}
			for _, key := range reflected.MapKeys() {
				entries[key.String()] = wire(reflected.MapIndex(key).Interface())
			}
			return entries
		case reflect.Struct:
			// sdkruntime.Opt: Value and Set.
			if set := reflected.FieldByName("Set"); set.IsValid() && set.Kind() == reflect.Bool {
				if !set.Bool() {
					return nil
				}
				return wire(reflected.FieldByName("Value").Interface())
			}
		}
		panic(fmt.Sprintf("cannot compare a %T as JSON", value))
	}
}

func plain(value any) any {
	return parse(show(wire(value)))
}

func show(value any) string {
	text, err := sdkruntime.EncodeJSON(value)
	if err != nil {
		return fmt.Sprintf("%v", value)
	}
	return string(text)
}

func obj(pairs ...any) map[string]any {
	entries := map[string]any{}
	for i := 0; i+1 < len(pairs); i += 2 {
		entries[pairs[i].(string)] = pairs[i+1]
	}
	return entries
}

func arr(items ...any) []any {
	return items
}

func spread(base any, other any) map[string]any {
	entries := map[string]any{}
	for _, part := range []any{base, other} {
		for key, value := range part.(map[string]any) {
			entries[key] = value
		}
	}
	return entries
}

func numberEqual(a, b json.Number) bool {
	left, okLeft := new(big.Rat).SetString(string(a))
	right, okRight := new(big.Rat).SetString(string(b))
	return okLeft && okRight && left.Cmp(right) == 0
}

// jsonEqual is deep equality of JSON values: true is not 1, 2 is 2.0, object keys have no order.
func jsonEqual(a, b any) bool {
	switch left := a.(type) {
	case nil:
		return b == nil
	case bool:
		right, isBool := b.(bool)
		return isBool && left == right
	case string:
		right, isString := b.(string)
		return isString && left == right
	case json.Number:
		right, isNumber := b.(json.Number)
		return isNumber && numberEqual(left, right)
	case []any:
		right, isList := b.([]any)
		if !isList || len(left) != len(right) {
			return false
		}
		for i := range left {
			if !jsonEqual(left[i], right[i]) {
				return false
			}
		}
		return true
	case map[string]any:
		right, isObject := b.(map[string]any)
		if !isObject || len(left) != len(right) {
			return false
		}
		for key, value := range left {
			other, present := right[key]
			if !present || !jsonEqual(value, other) {
				return false
			}
		}
		return true
	}
	return false
}

func assertJSON(t *testing.T, actual, expected any, negate bool) {
	t.Helper()
	if jsonEqual(actual, expected) == negate {
		t.Fatalf("expected %s%s, got %s", map[bool]string{true: "anything but ", false: ""}[negate], show(expected), show(actual))
	}
}

func assertBytes(t *testing.T, actual, expected []byte, negate bool) {
	t.Helper()
	if bytes.Equal(actual, expected) == negate {
		t.Fatalf("expected %v%v, got %v", map[bool]string{true: "anything but ", false: ""}[negate], expected, actual)
	}
}

// readAll reads a stream result whole, for assertions.
func readAll(reader io.Reader) []byte {
	data, err := io.ReadAll(reader)
	if err != nil {
		panic(err)
	}
	return data
}

func assertMatch(t *testing.T, value, pattern string, ignoreCase bool) {
	t.Helper()
	if ignoreCase {
		pattern = "(?i)" + pattern
	}
	if !regexp.MustCompile(pattern).MatchString(value) {
		t.Fatalf("%q does not match %s", value, pattern)
	}
}

func assertTrue(t *testing.T, condition bool, message string) {
	t.Helper()
	if !condition {
		t.Fatalf("%s", message)
	}
}

func assertIs[E error](t *testing.T, err error) E {
	t.Helper()
	var target E
	if !errors.As(err, &target) {
		t.Fatalf("expected %T, got %T: %v", target, err, err)
	}
	return target
}

func apiErr(err error) *sdkruntime.APIError {
	var target *sdkruntime.APIError
	if !errors.As(err, &target) {
		panic(fmt.Sprintf("expected an HTTP error, got %T: %v", err, err))
	}
	return target
}

// thrown runs f and returns what it panicked with, as an error.
func thrown(f func()) (caught error) {
	completed := false
	defer func() {
		if failure := recover(); failure != nil {
			if err, isError := failure.(error); isError {
				caught = err
			} else {
				caught = fmt.Errorf("%v", failure)
			}
		} else if completed {
			caught = errors.New("expected the code to panic")
		}
	}()
	f()
	completed = true
	return nil
}

func at[T any](items []T, index int) T {
	if index < 0 {
		index += len(items)
	}
	return items[index]
}

func mapOf[T any](items []T, f func(T) any) []any {
	result := make([]any, len(items))
	for i, item := range items {
		result[i] = f(item)
	}
	return result
}

func orElse(value *string, fallback string) string {
	if value == nil {
		return fallback
	}
	return *value
}
`;

export function goDialect(target: GoTarget): Dialect {
  const mockPackage = `${target.packageName}mock`;
  const className = (cls: ErrorClass): string => errorType(cls);
  return {
    language: "go",
    path: (base) => `${words(base).join("_").toLowerCase() || "tests"}/transpiled_test.go`,
    local,
    string: str,
    int: (text) => `int64(${text})`,
    float: (text) => `float64(${text})`,
    bool: (value) => String(value),
    parse: (text) => `parse(${str(text)})`,
    parseCode: (code) => `parse(${code})`,
    jsonObject: (entries) => `obj(${entries.map((entry) => `${str(entry.key)}, ${entry.code}`).join(", ")})`,
    jsonArray: (items) => `arr(${items.join(", ")})`,
    jsonSpread: (base, other) => `spread(${base}, ${other})`,
    plain: (code, union) => (union === undefined ? `plain(${code})` : `plain(payments.Encode${exported(union)}(${code}))`),
    primitive: (name, value) => {
      if (name === "int") return `int64(${String(value)})`;
      if (name === "number") return `float64(${String(value)})`;
      if (name === "bool") return String(value);
      if (name === "decimal") return `sdkruntime.Decimal(${str(String(value))})`;
      return str(String(value));
    },
    decodeAs: (type, json) => `decode(${decoderOf(type)}, ${json})`,
    optional: (code) => `sdkruntime.Some(${code})`,
    bytesBody: (code, stream) => (stream ? `bytes.NewReader(${code})` : code),
    streamResult: (code) => `readAll(${code})`,
    bytes: (values) => `[]byte{${values.join(", ")}}`,
    utf8: (text) => `[]byte(${text})`,
    text: (bytes) => `string(${bytes})`,
    mockClient: (settings) => {
      const fields = settings.map((setting) => `${exported(setting.name)}: ${setting.optional ? `sdkruntime.Some(${setting.code})` : setting.code}`);
      return [`client, mock := ${mockPackage}.New(payments.Options{${fields.join(", ")}})`, "_, _ = client, mock"];
    },
    rawClient: (client) => `${client}.Raw()`,
    invoke: (call: Invocation, mode) => {
      const params = call.needsParams
        ? [`payments.${exported(call.op.name)}Params{${call.params.map(({ param, code }) => `${exported(param.name)}: ${param.optional ? `sdkruntime.Some(${code})` : code}`).join(", ")}}`]
        : [];
      const expression = `${call.receiver}.${exported(call.op.name)}(${["ctx", ...call.positional, ...params].join(", ")})`;
      if (mode === "call") return expression;
      return call.raw || call.op.returns !== undefined ? `ok(${expression})` : `check(${expression})`;
    },
    mockOp: (mock, op) => `${mock}.${exported(op.name)}`,
    mockClock: (mock) => `${mock}.Clock`,
    mockEvents: (mock) => `${mock}.Events()`,
    calls: (mockOp) => `${mockOp}.Calls()`,
    then: (mockOp) => `${mockOp}.Then()`,
    returns: (mockOp, kind, value) => (kind === "nothing" ? `${mockOp}.ReturnsNothing()` : `${mockOp}.Returns(${value})`),
    fails: (mockOp, status, body) => `${mockOp}.Fails(${[String(status), ...(body === undefined ? [] : [body])].join(", ")})`,
    length: (code) => `len(${code})`,
    at: (code, index) => `at(${code}, ${index})`,
    map: (list, param, element, itemType, body) => {
      const type = element === "request" ? "sdkruntime.Request" : element === "event" ? "sdkruntime.RecordedEvent" : itemType === undefined ? undefined : goTypeOf(itemType);
      return type === undefined ? undefined : `mapOf(${list}, func(${param} ${type}) any { return ${body} })`;
    },
    orElse: (value, fallback) => `orElse(${value}, ${fallback})`,
    header: (owner, name) => `${owner}.Header(${name})`,
    requestField: (request, name) => `${request}.${name === "url" ? "URL" : name === "method" ? "Method" : "Body"}`,
    now: (clock) => `${clock}.Now()`,
    eventField: (event, name) => `${event}.${name === "name" ? "Name" : "Fields"}`,
    rawField: (raw, _op, name) => `${raw}.${name === "data" ? "Data" : "Response"}`,
    responseField: (response) => `${response}.Status`,
    modelField: (code, _owner: NamedType, field) => `${code}.${exported(field.name)}`,
    errorField: (error, cls, name) => {
      if (name === "message") return `${error}.Error()`;
      if (cls.kind === "decode" || cls.kind === "transport") return undefined;
      const read = { status: "Status", body: "Body", retryable: "Retryable()", name: "Name", requestId: "RequestID" }[name];
      return `apiErr(${error}).${read}`;
    },
    example: (type) => `${mockPackage}.Examples.${exported(type.name)}()`,
    assertJson: (actual, expected, negate) => `assertJSON(t, ${actual}, ${expected}, ${negate})`,
    assertBytes: (actual, expected, negate) => `assertBytes(t, ${actual}, ${expected}, ${negate})`,
    assertMatch: (value, pattern, ignoreCase) => (/\(\?[=!<]|\\[1-9]/.test(pattern) ? undefined : `assertMatch(t, ${value}, ${str(pattern)}, ${ignoreCase})`),
    assertCondition: (condition, message) => `assertTrue(t, ${condition}, ${str(message)})`,
    jsonSame: (actual, expected) => `jsonEqual(${actual}, ${expected})`,
    not: (condition) => `!(${condition})`,
    assertInstance: (error, cls) => `assertIs[${className(cls)}](t, ${error})`,
    rejects: (call, invocation, cls, name, body) => {
      const value = invocation !== undefined && (invocation.raw || invocation.op.returns !== undefined) ? `rejected(errOf(${call}))` : `rejected(${call})`;
      const variable = name ?? "err";
      const checked = cls === undefined ? [] : [`assertIs[${className(cls)}](t, ${variable})`];
      return ["{", `\t${variable} := ${value}`, `\t_ = ${variable}`, ...[...checked, ...body].map((line) => `\t${line}`), "}"];
    },
    throws: (code, cls) => [`assertIs[${className(cls)}](t, thrown(func() { ${code} }))`],
    declare: (name, code) => [`${name} := ${code}`, `_ = ${name}`],
    statement: (code) => [code],
    file: (header, _base, tests) => {
      const taken = new Set<string>();
      const names = tests.map((test) => {
        const stem = `Test${words(test.name).map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join("") || "Case"}`;
        let candidate = stem;
        for (let index = 2; taken.has(candidate); index += 1) candidate = `${stem}${index}`;
        taken.add(candidate);
        return candidate;
      });
      return [
        `// ${header}`,
        "package transpiled",
        "",
        "import (",
        '\t"bytes"',
        '\t"context"',
        '\t"encoding/json"',
        '\t"errors"',
        '\t"fmt"',
        '\t"io"',
        '\t"math/big"',
        '\t"reflect"',
        '\t"regexp"',
        '\t"testing"',
        "",
        `\tpayments ${str(target.module)}`,
        `\t${mockPackage} ${str(`${target.module}/${mockPackage}`)}`,
        `\tsdkruntime ${str(`${target.module}/internal/sdkruntime`)}`,
        ")",
        "",
        `var _ = payments.Servers`,
        `var _ = ${mockPackage}.Examples`,
        "",
        HELPERS.trimEnd(),
        ...tests.flatMap((test, index) => [
          "",
          `// ${test.name.replaceAll("\n", " ")}`,
          `func ${names[index] ?? "TestCase"}(t *testing.T) {`,
          "\tdefer recoverTo(t)",
          ...test.lines.map((line) => `\t${line}`),
          "}",
        ]),
        "",
      ].join("\n");
    },
  };
}
