// The Rust dialect of the typed test translator: one integration test file of a crate that depends on the SDK, run by
// `cargo test`. Standard library only: no regex crate, so assert.match is limited to literal text with ^ and $.
//
// Fact-forcing note (hook): imported by tests/translate.ts only; no data schema; instruction "hepsini çözelim".

import type { TypeNode } from "@sdkloom/ir";
import { rustString } from "../emit-rust.ts";
import type { Dialect, ErrorClass } from "./typed.ts";

export interface RustTarget {
  /** The library name of the crate, e.g. "example_payments". */
  readonly crate: string;
}

const KEYWORDS = new Set([
  "as", "async", "await", "break", "const", "continue", "crate", "dyn", "else", "enum", "extern", "false", "fn", "for", "if", "impl", "in",
  "let", "loop", "match", "mod", "move", "mut", "pub", "ref", "return", "self", "Self", "static", "struct", "super", "trait", "true", "type",
  "unsafe", "use", "where", "while", "abstract", "become", "box", "do", "final", "macro", "override", "priv", "typeof", "unsized", "virtual",
  "yield", "try",
]);

/** Helpers and imports of the generated file: a test local never takes them. Matches the style of gen-rust/names.ts. */
const RESERVED = new Set([
  "client", "mock", "examples", "mock_client", "parse", "plain", "obj", "arr", "spread", "decoded", "rejected", "at", "thrown", "json_equal",
  "assert_json", "assert_bytes", "assert_text", "api_of", "show", "rt", "std", "vec", "some", "none", "ok", "err", "string", "str", "i64", "f64", "bool",
]);

/** Names a model may not take; gen-rust appends "Model". Matches TAKEN_TYPES of packages/gen-rust/src/names.ts. */
const TAKEN_TYPES = new Set(["Kind", "Runtime", "Args", "CallOptions", "Clock", "State", "EventListener", "MiddlewareEntry", "OperationSpec", "RawResult", "SdkInfo", "StdTransport", "SystemClock", "HashMap", "BTreeMap", "Arc", "Mutex", "DecodeError", "DecodeFn", "FakeClock", "MockTransport", "OperationMock", "RecordedEvent", "Transport", "Next", "Middleware", "Context", "ToJson", "Mock", "Client", "Options", "RawClient", "Box", "Option", "Result", "Vec", "String", "Some", "None", "Ok", "Err", "Json", "Error", "Decimal", "Request", "Response", "Self"]);

function words(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .filter((word) => word !== "");
}

/** getPayment → get_payment; keywords get a trailing underscore. Matches `snake` of gen-rust. */
export function snake(name: string): string {
  const result = words(name).map((word) => word.toLowerCase()).join("_");
  const safe = /^[0-9]/.test(result) ? `n${result}` : result;
  return KEYWORDS.has(safe) ? `${safe}_` : safe;
}

function pascal(name: string): string {
  const result = words(name).map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join("");
  return /^[0-9]/.test(result) ? `N${result}` : result;
}

/** The Rust name of a model or union. Matches `typeName` of gen-rust. */
function typeName(name: string): string {
  const result = pascal(name);
  return TAKEN_TYPES.has(result) ? `${result}Model` : result;
}

function local(name: string): string {
  const result = snake(name);
  return RESERVED.has(result) ? `${result}_` : result;
}

const str = (text: string): string => `${rustString(text)}.to_string()`;

const DECODERS: Readonly<Record<string, string>> = {
  string: "rt::as_string",
  secret: "rt::as_string",
  datetime: "rt::as_string",
  decimal: "rt::as_decimal",
  int: "rt::as_integer",
  number: "rt::as_number",
  bool: "rt::as_boolean",
};

/** A decoder callable as (&Json, &str) -> Result<T, DecodeError>. */
function decoderOf(type: TypeNode): string {
  switch (type.kind) {
    case "primitive":
      return DECODERS[type.name] ?? "rt::as_string";
    case "enum":
      return `|v: &Json, p: &str| rt::as_enum(v, p, &[${type.values.map((value) => rustString(value)).join(", ")}])`;
    case "list":
      return `|v: &Json, p: &str| rt::as_list(v, p, ${decoderOf(type.item)})`;
    case "map":
      return `|v: &Json, p: &str| rt::as_map(v, p, ${decoderOf(type.value)})`;
    case "ref":
      return `${typeName(type.name)}::from_json`;
    default:
      return "rt::as_string";
  }
}

function errorTest(error: string, cls: ErrorClass): string {
  switch (cls.kind) {
    case "declared":
      return `${error}.is(${rustString(cls.name)})`;
    case "api":
      return `${error}.api().is_some()`;
    case "decode":
      return `matches!(${error}, Error::Decode(_))`;
    case "transport":
      return `matches!(${error}, Error::Transport(_))`;
  }
}

/**
 * assert.match without a regex engine: literal text, optionally anchored with ^ and $. Anything else (classes,
 * quantifiers, groups, alternatives, `.`) would be checked less strictly than in TypeScript, so it is not translated.
 */
function literalPattern(pattern: string): { readonly text: string; readonly start: boolean; readonly end: boolean } | undefined {
  const start = pattern.startsWith("^");
  const body = start ? pattern.slice(1) : pattern;
  let end = false;
  let text = "";
  for (let index = 0; index < body.length; index += 1) {
    const char = body.charAt(index);
    if (char === "\\") {
      const next = body.charAt(index + 1);
      if (next === "" || /[A-Za-z0-9]/.test(next)) return undefined;
      text += next;
      index += 1;
    } else if (char === "$" && index === body.length - 1) {
      end = true;
    } else if (".*+?()[]{}|^$".includes(char)) {
      return undefined;
    } else {
      text += char;
    }
  }
  return { text, start, end };
}

const HELPERS = `fn parse(text: &str) -> Json {
    Json::parse(text).expect("a JSON literal")
}

fn plain<T: ToJson + ?Sized>(value: &T) -> Json {
    value.to_json()
}

fn obj(entries: Vec<(&str, Json)>) -> Json {
    Json::object(entries)
}

fn arr(items: Vec<Json>) -> Json {
    Json::Array(items)
}

fn spread(base: Json, other: Json) -> Json {
    let mut result = base;
    if let Json::Object(fields) = other {
        for (key, value) in fields {
            result.set(&key, value);
        }
    }
    result
}

/// A failed decode panics with the Error itself, so assert.throws can tell a DecodeError from any other panic.
fn decoded<T>(result: Result<T, DecodeError>) -> T {
    match result {
        Ok(value) => value,
        Err(error) => std::panic::panic_any(Error::Decode(error)),
    }
}

fn rejected<T>(result: Result<T, Error>) -> Error {
    match result {
        Ok(_) => panic!("expected the call to fail"),
        Err(error) => error,
    }
}

fn thrown<F: FnOnce()>(f: F) -> Error {
    match std::panic::catch_unwind(std::panic::AssertUnwindSafe(f)) {
        Ok(()) => Error::thrown("expected the code to panic"),
        Err(payload) => match payload.downcast::<Error>() {
            Ok(error) => *error,
            Err(payload) => match payload.downcast::<String>() {
                Ok(message) => Error::thrown(*message),
                Err(_) => Error::thrown("a panic without a message"),
            },
        },
    }
}

fn api_of(error: &Error) -> &ApiError {
    error.api().expect("an HTTP error")
}

fn at<T: Clone>(items: &[T], index: isize) -> T {
    let position = if index < 0 { items.len() as isize + index } else { index };
    items[position as usize].clone()
}

fn show(value: &Json) -> String {
    value.to_json_string()
}

/// Deep equality of JSON values: true is not 1, 2 is 2.0, object keys have no order.
fn json_equal(left: &Json, right: &Json) -> bool {
    match (left, right) {
        (Json::Null, Json::Null) => true,
        (Json::Bool(a), Json::Bool(b)) => a == b,
        (Json::String(a), Json::String(b)) => a == b,
        (Json::Number(a), Json::Number(b)) => a == b || matches!((a.parse::<f64>(), b.parse::<f64>()), (Ok(x), Ok(y)) if x == y),
        (Json::Array(a), Json::Array(b)) => a.len() == b.len() && a.iter().zip(b.iter()).all(|(x, y)| json_equal(x, y)),
        (Json::Object(a), Json::Object(b)) => a.len() == b.len() && a.iter().all(|(key, value)| right.get(key).map_or(false, |other| json_equal(value, other))),
        _ => false,
    }
}

fn assert_json(actual: &Json, expected: &Json, negate: bool) {
    if json_equal(actual, expected) == negate {
        panic!("expected {}{}, got {}", if negate { "anything but " } else { "" }, show(expected), show(actual));
    }
}

fn assert_bytes(actual: &[u8], expected: &[u8], negate: bool) {
    if (actual == expected) == negate {
        panic!("expected {}{:?}, got {:?}", if negate { "anything but " } else { "" }, expected, actual);
    }
}

fn assert_text(value: &str, literal: &str, start: bool, end: bool, ignore_case: bool) {
    let (value, literal) = if ignore_case { (value.to_lowercase(), literal.to_lowercase()) } else { (value.to_string(), literal.to_string()) };
    let found = match (start, end) {
        (true, true) => value == literal,
        (true, false) => value.starts_with(&literal),
        (false, true) => value.ends_with(&literal),
        (false, false) => value.contains(&literal),
    };
    assert!(found, "{:?} does not match {:?}", value, literal);
}
`;

export function rustDialect(target: RustTarget): Dialect {
  const params = (call: Parameters<Dialect["invoke"]>[0]): string[] => {
    if (!call.needsParams) return [];
    const fields = call.params.map(({ param, code }) => `${snake(param.name)}: ${param.optional ? `Some(${code})` : code}`);
    return [`&${pascal(call.op.name)}Params { ${[...fields, "..Default::default()"].join(", ")} }`];
  };
  return {
    language: "rust",
    path: (base) => `tests/${words(base).join("_").toLowerCase() || "tests"}_transpiled.rs`,
    local,
    string: str,
    int: (text) => (/^-?\d+$/.test(text) ? `${text}_i64` : `(${text} as i64)`),
    float: (text) => `${text}_f64`,
    bool: (value) => String(value),
    parse: (text) => `parse(${rustString(text)})`,
    parseCode: (code) => `parse(&${code})`,
    jsonObject: (entries) => `obj(vec![${entries.map((entry) => `(${rustString(entry.key)}, ${entry.code})`).join(", ")}])`,
    jsonArray: (items) => `arr(vec![${items.join(", ")}])`,
    jsonSpread: (base, other) => `spread(${base}, ${other})`,
    plain: (code) => `plain(&${code})`,
    primitive: (name, value) => {
      if (name === "int") return `${String(value)}_i64`;
      if (name === "number") return `${String(value)}_f64`;
      if (name === "bool") return String(value);
      if (name === "decimal") return `Decimal::new(${rustString(String(value))})`;
      return str(String(value));
    },
    decodeAs: (type, json) => (type.kind === "ref" ? `decoded(${typeName(type.name)}::from_json(&${json}, "$"))` : `decoded((${decoderOf(type)})(&${json}, "$"))`),
    optional: (code) => `Some(${code})`,
    // A stream body is any reader, moved into the call (see invoke).
    bytesBody: (code, stream) => (stream ? `std::io::Cursor::new(${code})` : code),
    // A stream result is a reader over the body as it arrives: read it whole.
    streamResult: (code) => `{ let mut reader = ${code}; let mut data = Vec::new(); std::io::Read::read_to_end(&mut reader, &mut data).unwrap(); data }`,
    bytes: (values) => `vec![${values.map((value, index) => (index === 0 ? `${value}_u8` : String(value))).join(", ")}]`,
    utf8: (text) => `(${text}).into_bytes()`,
    text: (bytes) => `String::from_utf8_lossy(&${bytes}).into_owned()`,
    mockClient: (settings) => {
      const fields = settings.map((setting) => `${snake(setting.name)}: ${setting.optional ? `Some(${setting.code})` : setting.code}`);
      return [`let (client, mock) = mock_client(Options { ${[...fields, "..Default::default()"].join(", ")} });`];
    },
    rawClient: (client) => `${client}.raw()`,
    invoke: (call, mode) => {
      const pathCount = call.op.params.filter((param) => param.in === "path").length;
      const positional = call.positional.map((code, index) => {
        const param = call.op.params.filter((candidate) => candidate.in === "path")[index];
        const streamBody = index === pathCount && call.op.body?.kind === "primitive" && call.op.body.name === "stream";
        const byValue = streamBody || (index < pathCount && param?.type.kind === "primitive" && ["int", "number", "bool"].includes(param.type.name));
        return byValue ? code : `&${code}`;
      });
      const args = [...(call.raw ? ["&CallOptions::default()"] : []), ...positional, ...params(call)];
      const expression = `${call.receiver}.${snake(call.op.name)}(${args.join(", ")})`;
      return mode === "call" ? expression : `${expression}.unwrap()`;
    },
    mockOp: (mock, op) => `${mock}.${snake(op.name)}`,
    mockClock: (mock) => `${mock}.clock`,
    mockEvents: (mock) => `${mock}.events()`,
    calls: (mockOp) => `${mockOp}.calls()`,
    then: (mockOp) => `${mockOp}.then()`,
    returns: (mockOp, kind, value) => (kind === "nothing" ? `${mockOp}.returns_nothing()` : kind === "bytes" ? `${mockOp}.returns_bytes(${value})` : `${mockOp}.returns(${value})`),
    fails: (mockOp, status, body) => `${mockOp}.fails(${status}, ${body === undefined ? "None" : `Some(${body})`})`,
    length: (code) => `(${code}.len() as i64)`,
    at: (code, index) => `at(&${code}, ${index})`,
    map: (list, param, _element, _itemType, body) => `${list}.iter().map(|${param}| ${body}).collect::<Vec<Json>>()`,
    orElse: (value, fallback) => `${value}.unwrap_or(${fallback})`,
    header: (owner, name) => `${owner}.header(&${name})`,
    requestField: (request, name) => (name === "body" ? `${request}.body.clone().unwrap_or_default()` : `${request}.${name}.clone()`),
    now: (clock) => `${clock}.now()`,
    eventField: (event, name) => `${event}.${name}.clone()`,
    rawField: (raw, _op, name) => `${raw}.${name}.clone()`,
    responseField: (response) => `(${response}.status as i64)`,
    modelField: (code, _owner, field) => `${code}.${snake(field.name)}.clone()`,
    errorField: (error, cls, name) => {
      if (name === "message") return `${error}.to_string()`;
      if (cls.kind === "decode" || cls.kind === "transport") return name === "name" ? `${error}.name().to_string()` : undefined;
      const reads = { status: `(api_of(&${error}).status as i64)`, body: `api_of(&${error}).body.clone()`, retryable: `api_of(&${error}).retryable()`, name: `${error}.name().to_string()`, requestId: `api_of(&${error}).request_id.clone()` };
      return reads[name];
    },
    example: (type) => `examples::${snake(type.name)}()`,
    assertJson: (actual, expected, negate) => `assert_json(&${actual}, &${expected}, ${negate});`,
    assertBytes: (actual, expected, negate) => `assert_bytes(&${actual}, &${expected}, ${negate});`,
    assertMatch: (value, pattern, ignoreCase) => {
      const literal = literalPattern(pattern);
      return literal === undefined ? undefined : `assert_text(&${value}, ${rustString(literal.text)}, ${literal.start}, ${literal.end}, ${ignoreCase});`;
    },
    assertCondition: (condition, message) => `assert!(${condition}, ${rustString(message)});`,
    jsonSame: (actual, expected) => `json_equal(&${actual}, &${expected})`,
    not: (condition) => `!(${condition})`,
    assertInstance: (error, cls) => `assert!(${errorTest(error, cls)}, ${rustString(`instanceof ${cls.ts}`)});`,
    rejects: (call, _invocation, cls, name, body) => {
      const variable = name ?? "error";
      const checked = cls === undefined ? [] : [`assert!(${errorTest(variable, cls)}, ${rustString(`instanceof ${cls.ts}`)});`];
      return ["{", `    let ${variable} = rejected(${call});`, ...[...checked, ...body].map((line) => `    ${line}`), "}"];
    },
    throws: (code, cls) => {
      return [`let caught = thrown(|| {`, `    ${code};`, "});", `assert!(${errorTest("caught", cls)}, ${rustString(`instanceof ${cls.ts}`)});`];
    },
    declare: (name, code) => [`let ${name} = ${code};`],
    statement: (code) => [`${code};`],
    file: (header, _base, tests) => {
      const taken = new Set<string>();
      const names = tests.map((test) => {
        const stem = `test_${words(test.name).map((word) => word.toLowerCase()).join("_") || "case"}`;
        let candidate = stem;
        for (let index = 2; taken.has(candidate); index += 1) candidate = `${stem}_${index}`;
        taken.add(candidate);
        return candidate;
      });
      return [
        `// ${header}`,
        "#![allow(unused_imports, unused_variables, unused_mut, dead_code, deprecated, clippy::all)]",
        "",
        `use ${target.crate}::mock::{examples, mock_client};`,
        `use ${target.crate}::support as rt;`,
        `use ${target.crate}::support::Clock;`,
        `use ${target.crate}::*;`,
        `use ${target.crate}::support::DecodeError;`,
        "",
        HELPERS.trimEnd(),
        ...tests.flatMap((test, index) => [
          "",
          `// ${test.name.replaceAll("\n", " ")}`,
          "#[test]",
          `fn ${names[index] ?? "test_case"}() {`,
          ...test.lines.map((line) => `    ${line}`),
          "}",
        ]),
        "",
      ].join("\n");
    },
  };
}
