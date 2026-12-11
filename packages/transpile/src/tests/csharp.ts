// The C# dialect of the typed test translator: a *Tests class of public static async methods, run by the minimal runner
// `sdkloom test` compiles next to them (no xUnit, no MSTest). Models are the SDK's own FromJson applied to JSON.
//
// Fact-forcing note (hook): imported by tests/translate.ts only; no data schema; instruction "hepsini çözelim".

import type { Ir, TypeNode } from "@sdkloom/ir";
import { csharpString } from "../emit-csharp.ts";
import type { Dialect, ErrorClass } from "./typed.ts";

export interface CSharpTarget {
  /** The namespace of the SDK, e.g. "Example.Payments". */
  readonly namespace: string;
}

const KEYWORDS = new Set([
  "abstract", "as", "base", "bool", "break", "byte", "case", "catch", "char", "checked", "class", "const", "continue", "decimal", "default",
  "delegate", "do", "double", "else", "enum", "event", "explicit", "extern", "false", "finally", "fixed", "float", "for", "foreach", "goto",
  "if", "implicit", "in", "int", "interface", "internal", "is", "lock", "long", "namespace", "new", "null", "object", "operator", "out",
  "override", "params", "private", "protected", "public", "readonly", "ref", "return", "sbyte", "sealed", "short", "sizeof", "stackalloc",
  "static", "string", "struct", "switch", "this", "throw", "true", "try", "typeof", "uint", "ulong", "unchecked", "unsafe", "ushort", "using",
  "virtual", "void", "volatile", "while",
]);

/** Names a model may not take; gen-csharp appends "Model". Matches TAKEN_TYPES of packages/gen-csharp/src/names.ts. */
const TAKEN_TYPES = new Set([
  "Client", "Options", "RawClient", "Json", "JsonKind", "Js", "Decode", "Encode", "Maybe", "HttpRequest", "HttpResponse", "Context", "Next",
  "Middleware", "Task", "Exception", "Math", "String", "Object", "Array", "Func", "Action", "Url", "Call", "CallArgs", "CallOptions",
  "RawResult", "SdkException", "ApiException", "Examples", "Mock", "MockClient", "Middlewares", "Version", "State", "Events", "BodyKind",
  "ITransport", "IClock", "IToJson", "Dictionary", "KeyValuePair", "IReadOnlyList", "IReadOnlyDictionary", "Runtime", "Testing", "FakeClock",
  "SystemClock", "MockTransport", "MockRoute", "OperationMock", "RecordedEvent", "HttpClientTransport", "ClientRuntime", "OperationSpec",
  "ErrorFactory", "MiddlewareEntry", "EventListener", "SendOptions", "DecodeException", "TransportException", "OperationInfo", "SdkInfo",
  "ArgumentException", "Program", "BodyStreams",
]);

function words(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .filter((word) => word !== "");
}

/** payment-method → PaymentMethod. Matches `pascal` of gen-csharp. */
export function pascal(name: string): string {
  const result = words(name).map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join("");
  return /^[0-9]/.test(result) ? `N${result}` : result;
}

/** getPayment → getPayment; keywords get an @. Matches `camel` of gen-csharp. */
function camel(name: string): string {
  const result = pascal(name);
  const lower = result.charAt(0).toLowerCase() + result.slice(1);
  return KEYWORDS.has(lower) ? `@${lower}` : lower;
}

function typeName(name: string): string {
  const result = pascal(name);
  return TAKEN_TYPES.has(result) ? `${result}Model` : result;
}

const str = csharpString;

const CS_TYPES: Readonly<Record<string, string>> = { string: "string", secret: "string", datetime: "string", decimal: "decimal", int: "long", number: "double", bool: "bool", bytes: "byte[]", stream: "byte[]" };

const DECODERS: Readonly<Record<string, string>> = {
  string: "Decode.String",
  secret: "Decode.String",
  datetime: "Decode.String",
  decimal: "Decode.Decimal",
  int: "Decode.Integer",
  number: "Decode.Number",
  bool: "Decode.Boolean",
};

function exceptionName(cls: ErrorClass): string {
  if (cls.kind === "declared") return `${pascal(cls.name).replace(/(Error|Exception)$/, "")}Exception`;
  return cls.kind === "api" ? "ApiException" : cls.kind === "decode" ? "DecodeException" : "TransportException";
}

/** The helpers of a generated test file, in a class of its own (its name does not end in "Tests": the runner skips it). */
function helpers(support: string): string[] {
  return `internal static class ${support}
{
    public static Json Parse(string text) => Json.Parse(text);

    public static Json Obj(params (string Key, Json Value)[] entries) => Json.Object(entries);

    public static Json Arr(params Json[] items) => Json.Array(items);

    public static Json Spread(Json baseValue, Json other)
    {
        var result = baseValue;
        foreach (var field in other.Fields)
        {
            result = result.With(field.Key, field.Value);
        }

        return result;
    }

    /// <summary>A failed decode throws the SDK's own DecodeException.</summary>
    public static T Decoded<T>(Func<Json, string, T> decode, Json json) => decode(json, "$");

    public static Json Plain(object? value)
    {
        switch (value)
        {
            case null: return Json.Null;
            case Json json: return json;
            case string text: return Json.Str(text);
            case bool flag: return Json.Bool(flag);
            case int number: return Json.Int(number);
            case long number: return Json.Int(number);
            case double number: return Json.Float(number);
            case decimal number: return Encode.Decimal(number);
            case IToJson model: return model.ToJson();
            case System.Collections.IEnumerable items:
                var isMap = value.GetType().GetInterfaces().Any(type => type.IsGenericType && type.GetGenericTypeDefinition() == typeof(IReadOnlyDictionary<,>));
                var entries = new List<KeyValuePair<string, Json>>();
                var list = new List<Json>();
                foreach (var item in items)
                {
                    if (isMap)
                    {
                        var pair = item!.GetType();
                        entries.Add(new KeyValuePair<string, Json>((string)pair.GetProperty("Key")!.GetValue(item)!, Plain(pair.GetProperty("Value")!.GetValue(item))));
                    }
                    else
                    {
                        list.Add(Plain(item));
                    }
                }

                return isMap ? Json.Object(entries) : Json.Array(list);
        }

        var kind = value.GetType();
        if (kind.IsGenericType && kind.GetGenericTypeDefinition() == typeof(Maybe<>))
        {
            return (bool)kind.GetProperty("IsSet")!.GetValue(value)! ? Plain(kind.GetProperty("Value")!.GetValue(value)) : Json.Null;
        }

        throw new InvalidOperationException("cannot compare a " + kind.Name + " as JSON");
    }

    public static T At<T>(IReadOnlyList<T> items, int index) => items[index < 0 ? items.Count + index : index];

    /// <summary>Deep equality of JSON values: true is not 1, 2 is 2.0, object keys have no order.</summary>
    public static bool JsonEqual(Json left, Json right)
    {
        if (left.Kind != right.Kind)
        {
            return false;
        }

        switch (left.Kind)
        {
            case JsonKind.Null: return true;
            case JsonKind.Bool: return left.AsBool() == right.AsBool();
            case JsonKind.String: return left.AsString() == right.AsString();
            case JsonKind.Number:
                return left.NumberString == right.NumberString
                    || (double.TryParse(left.NumberString, System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out var a)
                        && double.TryParse(right.NumberString, System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out var b) && a == b);
            case JsonKind.Array:
                return left.Items.Count == right.Items.Count && left.Items.Zip(right.Items, JsonEqual).All(same => same);
            default:
                return left.Fields.Count == right.Fields.Count && left.Fields.All(field => right.Get(field.Key) is Json other && JsonEqual(field.Value, other));
        }
    }

    public static void AssertJson(Json actual, Json expected, bool negate)
    {
        if (JsonEqual(actual, expected) == negate)
        {
            throw new InvalidOperationException("expected " + (negate ? "anything but " : "") + expected + ", got " + actual);
        }
    }

    public static void AssertBytes(byte[] actual, byte[] expected, bool negate)
    {
        if (actual.SequenceEqual(expected) == negate)
        {
            throw new InvalidOperationException("expected " + (negate ? "anything but " : "") + BitConverter.ToString(expected) + ", got " + BitConverter.ToString(actual));
        }
    }

    public static void AssertMatch(string value, string pattern, bool ignoreCase)
    {
        if (!System.Text.RegularExpressions.Regex.IsMatch(value, pattern, ignoreCase ? System.Text.RegularExpressions.RegexOptions.IgnoreCase : System.Text.RegularExpressions.RegexOptions.None))
        {
            throw new InvalidOperationException("\\"" + value + "\\" does not match " + pattern);
        }
    }

    public static void AssertTrue(bool condition, string message)
    {
        if (!condition)
        {
            throw new InvalidOperationException(message);
        }
    }

    public static T AssertIs<T>(object? error)
        where T : class
    {
        return error as T ?? throw new InvalidOperationException("expected " + typeof(T).Name + ", got " + (error?.GetType().Name ?? "nothing") + ": " + error);
    }

    /// <summary>Awaits a call that must fail with a T (subclasses count, as instanceof does).</summary>
    public static async Task<T> Rejects<T>(Func<Task> call)
        where T : Exception
    {
        try
        {
            await call().ConfigureAwait(false);
        }
        catch (Exception error)
        {
            return error as T ?? throw new InvalidOperationException("expected " + typeof(T).Name + ", got " + error.GetType().Name + ": " + error.Message);
        }

        throw new InvalidOperationException("expected the call to fail");
    }

    public static T Throws<T>(Action code)
        where T : Exception
    {
        try
        {
            code();
        }
        catch (Exception error)
        {
            return error as T ?? throw new InvalidOperationException("expected " + typeof(T).Name + ", got " + error.GetType().Name + ": " + error.Message);
        }

        throw new InvalidOperationException("expected the code to throw");
    }
}`.split("\n");
}

export function csharpDialect(ir: Ir, target: CSharpTarget, base: string): Dialect {
  const className = `${pascal(base)}TranspiledTests`;
  const support = `${pascal(base)}Support`;
  const check = (name: string): string => `${support}.${name}`;
  const named = (name: string) => ir.types.find((candidate) => candidate.name === name);
  const csType = (type: TypeNode): string => {
    switch (type.kind) {
      case "primitive":
        return CS_TYPES[type.name] ?? "object";
      case "enum":
        return "string";
      case "list":
        return `IReadOnlyList<${csType(type.item)}>`;
      case "map":
        return `IReadOnlyDictionary<string, ${csType(type.value)}>`;
      case "ref":
        return named(type.name)?.type.kind === "union" ? `I${typeName(type.name)}` : typeName(type.name);
      default:
        return "object";
    }
  };
  const decoderOf = (type: TypeNode): string => {
    switch (type.kind) {
      case "primitive":
        return DECODERS[type.name] ?? "Decode.String";
      case "enum":
        return `(v, p) => Decode.Enum(v, p, ${type.values.map(str).join(", ")})`;
      case "list":
        return `(v, p) => Decode.List(v, p, ${decoderOf(type.item)})`;
      case "map":
        return `(v, p) => Decode.Map(v, p, ${decoderOf(type.value)})`;
      case "ref":
        return `${typeName(type.name)}.FromJson`;
      default:
        return "Decode.String";
    }
  };
  return {
    language: "csharp",
    path: () => `${className}.cs`,
    local: camel,
    string: str,
    int: (text) => `${text}L`,
    float: (text) => (/[.eE]/.test(text) ? text : `${text}.0`),
    bool: (value) => String(value),
    parse: (text) => `${check("Parse")}(${str(text)})`,
    parseCode: (code) => `${check("Parse")}(${code})`,
    jsonObject: (entries) => `${check("Obj")}(${entries.map((entry) => `(${str(entry.key)}, ${entry.code})`).join(", ")})`,
    jsonArray: (items) => `${check("Arr")}(${items.join(", ")})`,
    jsonSpread: (base, other) => `${check("Spread")}(${base}, ${other})`,
    plain: (code, union) => (union === undefined ? `${check("Plain")}(${code})` : `${check("Plain")}(${typeName(union)}.ToJson(${code}))`),
    primitive: (name, value) => {
      if (name === "int") return `${String(value)}L`;
      if (name === "number") return Number.isInteger(value) ? `${String(value)}.0` : String(value);
      if (name === "bool") return String(value);
      if (name === "decimal") return `${String(value)}m`;
      return str(String(value));
    },
    decodeAs: (type, json) => {
      const decoder = decoderOf(type);
      return decoder.includes("=>") ? `${check("Decoded")}((Func<Json, string, ${csType(type)}>)(${decoder}), ${json})` : `${check("Decoded")}(${decoder}, ${json})`;
    },
    optional: (code) => code,
    bytesBody: (code, stream) => (stream ? `new System.IO.MemoryStream(${code})` : code),
    streamResult: (code) => `BodyStreams.ReadAll(${code})`,
    bytes: (values) => `new byte[] { ${values.join(", ")} }`,
    utf8: (text) => `System.Text.Encoding.UTF8.GetBytes(${text})`,
    text: (bytes) => `System.Text.Encoding.UTF8.GetString(${bytes})`,
    mockClient: (settings) => {
      const fields = settings.map((setting) => `${pascal(setting.name)} = ${setting.code}`);
      return [`var (client, mock) = MockClient.Create(new Options { ${fields.join(", ")} });`];
    },
    rawClient: (client) => `${client}.Raw`,
    invoke: (call, mode) => {
      const params = call.needsParams ? [`new ${pascal(call.op.name)}Params { ${call.params.map(({ param, code }) => `${pascal(param.name)} = ${code}`).join(", ")} }`] : [];
      const expression = `${call.receiver}.${pascal(call.op.name)}Async(${[...call.positional, ...params].join(", ")})`;
      return mode === "call" ? expression : `(await ${expression})`;
    },
    mockOp: (mock, op) => `${mock}.${pascal(op.name)}`,
    mockClock: (mock) => `${mock}.Clock`,
    mockEvents: (mock) => `${mock}.Events()`,
    calls: (mockOp) => `${mockOp}.Calls()`,
    then: (mockOp) => `${mockOp}.Then()`,
    returns: (mockOp, kind, value) => (kind === "nothing" ? `${mockOp}.ReturnsNothing()` : kind === "bytes" ? `${mockOp}.ReturnsBytes(${value})` : `${mockOp}.Returns(${value})`),
    fails: (mockOp, status, body) => `${mockOp}.Fails(${[String(status), ...(body === undefined ? [] : [body])].join(", ")})`,
    length: (code) => `${code}.Count`,
    at: (code, index) => `${check("At")}(${code}, ${index})`,
    map: (list, param, _element, _itemType, body) => `${list}.Select(${param} => ${body}).ToList()`,
    orElse: (value, fallback) => `(${value} ?? ${fallback})`,
    header: (owner, name) => `${owner}.Header(${name})`,
    requestField: (request, name) => (name === "body" ? `(${request}.Body ?? Array.Empty<byte>())` : `${request}.${pascal(name)}`),
    now: (clock) => `${clock}.Now()`,
    eventField: (event, name) => `${event}.${pascal(name)}`,
    rawField: (raw, op, name) => (name === "data" ? `${raw}.Data` : op.returns === undefined ? raw : `${raw}.Response`),
    responseField: (response) => `${response}.Status`,
    modelField: (code, _owner, field) => `${code}.${pascal(field.name)}`,
    errorField: (error, cls, name) => {
      if (name === "message") return `${error}.Message`;
      if (cls.kind === "decode" || cls.kind === "transport") return name === "name" ? undefined : undefined;
      const read = { status: "Status", body: "Body", retryable: "Retryable", name: "Name", requestId: "RequestId" }[name];
      return `((ApiException)${error}).${read}`;
    },
    example: (type) => `Examples.${typeName(type.name)}()`,
    assertJson: (actual, expected, negate) => `${check("AssertJson")}(${actual}, ${expected}, ${negate});`,
    assertBytes: (actual, expected, negate) => `${check("AssertBytes")}(${actual}, ${expected}, ${negate});`,
    assertMatch: (value, pattern, ignoreCase) => `${check("AssertMatch")}(${value}, ${str(pattern)}, ${ignoreCase});`,
    assertCondition: (condition, message) => `${check("AssertTrue")}(${condition}, ${str(message)});`,
    jsonSame: (actual, expected) => `${check("JsonEqual")}(${actual}, ${expected})`,
    not: (condition) => `!(${condition})`,
    assertInstance: (error, cls) => `${check("AssertIs")}<${exceptionName(cls)}>(${error});`,
    rejects: (call, _invocation, cls, name, body) => {
      const type = cls === undefined ? "Exception" : exceptionName(cls);
      if (name === undefined) return [`await ${check("Rejects")}<${type}>(() => ${call});`];
      return ["{", `    var ${name} = await ${check("Rejects")}<${type}>(() => ${call});`, ...body.map((line) => `    ${line}`), "}"];
    },
    throws: (code, cls) => [`${check("Throws")}<${exceptionName(cls)}>(() => ${code});`],
    declare: (name, code) => [`var ${name} = ${code};`],
    statement: (code) => [`${code.startsWith("(await ") && code.endsWith(")") && !code.slice(1).includes("(await ") ? code.slice(1, -1) : code};`],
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
        "#pragma warning disable CS0618, CS1998, CS8600, CS8602, CS8604, CS0219",
        "",
        "using System;",
        "using System.Collections.Generic;",
        "using System.Linq;",
        "using System.Threading.Tasks;",
        `using ${target.namespace};`,
        `using ${target.namespace}.Runtime;`,
        `using ${target.namespace}.Testing;`,
        "",
        ...helpers(support),
        "",
        `public static class ${className}`,
        "{",
        ...tests.flatMap((test, index) => [
          ...(index === 0 ? [] : [""]),
          `    /// <summary>${test.name.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll("\n", " ")}</summary>`,
          `    public static async Task ${names[index] ?? "TestCase"}()`,
          "    {",
          ...test.lines.map((line) => `        ${line}`),
          "    }",
        ]),
        "}",
        "",
      ].join("\n");
    },
  };
}
