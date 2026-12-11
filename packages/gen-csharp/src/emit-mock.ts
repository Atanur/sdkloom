// Testing.cs (namespace <Ns>.Testing): MockClient.Create() gives a client answered by typed mocks, a fake clock and
// recorded events; Examples gives small valid values. Generated types are named with global:: so a mock or an example
// named like a model never hides it.

import { variantLabel, type Ir, type ObjectType, type TypeNode } from "@sdkloom/ir";
import { configFields, mockResultType, resultKind, textEvents } from "./emit-client.ts";
import { propertyName } from "./emit-models.ts";
import { csharp, csType, decoder, doc, encoder, example, exampleVariant, nullableDecoder, nullableEncoder, pascal, qualifier, str, typeName, unionInterface } from "./names.ts";

const MOCK_BASE_URL = "http://mock.sdkloom.invalid";
const OPTION_NAMES = ["Server", "BaseUrl", "Transport", "TimeoutMs", "Middleware", "OnEvent", "OnEvents", "Tracer", "Clock"];

function placeholder(type: TypeNode): string | undefined {
  if (type.kind === "enum") return str(type.values[0] ?? "");
  if (type.kind === "primitive" && ["string", "secret", "datetime"].includes(type.name)) return '"test"';
  return undefined;
}

/** Members of Mock besides the operation mocks. */
const MOCK_MEMBERS = ["Transport", "Clock", "Events", "Record"];

export function emitMock(ir: Ir, header: string, namespace: string): string {
  ir.operations.forEach((operation) => {
    if (MOCK_MEMBERS.includes(pascal(operation.name))) throw new Error(`operation ${operation.name} would clash with Mock.${pascal(operation.name)} in the C# test helpers; rename the operation`);
  });
  const q = qualifier(ir, namespace);
  const writer = csharp().line(header).line("#pragma warning disable CS0618 // mocks cover deprecated operations too").line();
  ["System", "System.Collections.Generic", `${namespace}.Runtime`].forEach((name) => writer.line(`using ${name};`));
  writer.line().line(`namespace ${namespace}.Testing`).line("{").indent((ns) => {
    doc(ns, ["One typed mock per operation, plus the transport, the fake clock and the events middleware emitted."]);
    ns.line("public sealed class Mock").line("{").indent((body) => {
      body.line("private readonly object _gate = new object();").line("private readonly List<RecordedEvent> _events = new List<RecordedEvent>();").line();
      body.line("internal Mock(MockTransport transport, FakeClock clock)").line("{").indent((fn) => {
        fn.line("Transport = transport;").line("Clock = clock;");
        ir.operations.forEach((operation) => {
          if (operation.events !== undefined) {
            // Emits() takes the events; their data is checked and written as JSON, or as text for a string stream.
            const data = q(csType(ir, operation.events));
            const text = textEvents(operation.events);
            const decode = text ? "null" : q(decoder(ir, operation.events, `operations.${operation.name}.events`));
            const encode = text ? "value => Json.Str(value)" : `value => ${q(encoder(ir, operation.events, "value"))}`;
            fn.line(`${pascal(operation.name)} = new OperationMock<${data}>(${str(operation.name)}, transport.Route(${str(operation.method)}, ${str(operation.path)}), ${decode}, ${encode});`);
            return;
          }
          const type = q(mockResultType(ir, operation) ?? "object?");
          const json = resultKind(operation) === "json";
          const nullable = operation.returnsNullable === true;
          const decode = json ? q((nullable ? nullableDecoder : decoder)(ir, operation.returns as TypeNode, `operations.${operation.name}.returns`)) : "null";
          const encode = json ? `value => ${q((nullable ? nullableEncoder : encoder)(ir, operation.returns as TypeNode, "value"))}` : "null";
          fn.line(`${pascal(operation.name)} = new OperationMock<${type}>(${str(operation.name)}, transport.Route(${str(operation.method)}, ${str(operation.path)}), ${decode}, ${encode});`);
        });
      });
      body.line("}").line();
      body.line("public MockTransport Transport { get; }").line().line("public FakeClock Clock { get; }").line();
      ir.operations.forEach((operation) => {
        const type = operation.events === undefined ? mockResultType(ir, operation) ?? "object?" : csType(ir, operation.events);
        body.line(`public OperationMock<${q(type)}> ${pascal(operation.name)} { get; }`).line();
      });
      doc(body, ["The events middleware emitted, in order."]);
      body.line("public IReadOnlyList<RecordedEvent> Events()").line("{").indent((fn) => fn.line("lock (_gate)").line("{").indent((inner) => inner.line("return _events.ToArray();")).line("}")).line("}").line();
      body.line("internal void Record(string name, Json fields)").line("{").indent((fn) => fn.line("lock (_gate)").line("{").indent((inner) => inner.line("_events.Add(new RecordedEvent(name, fields));")).line("}")).line("}");
    });
    ns.line("}").line();

    doc(ns, ["Builds clients for tests."]);
    ns.line("public static class MockClient").line("{").indent((body) => {
      doc(body, ["A Client whose calls the returned Mock answers; middleware still runs. Required options left empty get placeholders; the given options are not changed."]);
      body.line(`public static (${q("Client")} Client, Mock Mock) Create(${q("Options")}? options = null)`).line("{").indent((fn) => {
        fn.line(`var settings = options ?? new ${q("Options")}();`);
        fn.line("var transport = new MockTransport();").line("var clock = new FakeClock();").line("var mock = new Mock(transport, clock);");
        fn.line(`var copy = new ${q("Options")}`).line("{").indent((fields) => {
          configFields(ir).forEach((item) => {
            const name = pascal(item.name);
            const value = placeholder(item.type);
            const empty = item.credential === true ? `settings.${name}.IsEmpty` : `settings.${name}.Length == 0`;
            fields.line(`${name} = ${!item.optional && value !== undefined ? `${empty} ? ${value} : settings.${name}` : `settings.${name}`},`);
          });
          OPTION_NAMES.filter((name) => !["BaseUrl", "Transport", "Clock", "OnEvent", "OnEvents"].includes(name)).forEach((name) => fields.line(`${name} = settings.${name},`));
          fields.line(`BaseUrl = ${str(MOCK_BASE_URL)},`).line("Transport = transport,").line("Clock = clock,");
          fields.line("OnEvent = (name, fields) =>").line("{").indent((fn2) => fn2.line("mock.Record(name, fields);")).line("},");
          fields.line("OnEvents = Events.Combine(settings.OnEvent, settings.OnEvents),");
        });
        fn.line("};");
        fn.line(`return (new ${q("Client")}(copy), mock);`);
      });
      body.line("}");
    });
    ns.line("}").line();

    doc(ns, ["Small, valid example values; change the fields a test cares about."]);
    ns.line("public static class Examples").line("{").indent((body) => {
      [...ir.types].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)).forEach((named, index) => {
        if (index > 0) body.line();
        if (named.type.kind === "object") {
          const node: ObjectType = named.type;
          const required = node.fields.filter((item) => !item.optional && !item.nullable);
          body.line(`public static ${q(typeName(named.name))} ${typeName(named.name)}() => new ${q(typeName(named.name))}`).line("{").indent((fields) => {
            required.forEach((item) => fields.line(`${propertyName(named.name, item.name)} = ${example(ir, item.type, `types.${named.name}.${item.name}`, q)},`));
          });
          body.line("};");
        } else if (named.type.kind === "oneOf") {
          const first = exampleVariant(ir, named.name, named.type.variants);
          if (first === undefined) throw new Error(`types.${named.name}: a oneOf needs a variant`);
          doc(body, [`A ${typeName(named.name)} holding its first variant.`]);
          body.line(`public static ${q(typeName(named.name))} ${typeName(named.name)}() => ${q(typeName(named.name))}.From${variantLabel(first)}(${example(ir, first, `types.${named.name}`, q)});`);
        } else if (named.type.kind === "union") {
          const first = exampleVariant(ir, named.name, named.type.variants.map((variant) => ({ kind: "ref" as const, name: variant.type })));
          if (first === undefined) throw new Error(`types.${named.name}: a union needs a variant`);
          doc(body, [`The first variant, a ${typeName(first.name)}.`]);
          body.line(`public static ${q(unionInterface(named.name))} ${typeName(named.name)}() => ${typeName(first.name)}();`);
        }
      });
    });
    ns.line("}");
  });
  writer.line("}");
  return writer.toString().replace(/\n\n(\s*)}\n/g, "\n$1}\n");
}
