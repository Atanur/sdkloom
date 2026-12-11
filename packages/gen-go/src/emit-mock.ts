// <pkg>mock/mock.go: New() gives a client answered by typed mocks, a fake clock and recorded events; Examples gives
// small valid values.

import { isRecursive, variantLabel, type Ir, type ObjectType, type Operation, type TypeNode } from "@sdkloom/ir";
import { shape } from "./emit-models.ts";
import { configFields, resultKind, resultType, textEvents } from "./emit-client.ts";
import { decoder, doc, encoderFunc, example, exported, go, goType, resultDecoder, resultEncoderFunc, RUNTIME, runtimeImport, str } from "./names.ts";

const MOCK_BASE_URL = "http://mock.sdkloom.invalid";

function placeholder(type: TypeNode): string | undefined {
  if (type.kind === "enum") return str(type.values[0] ?? "");
  if (type.kind !== "primitive") return undefined;
  if (["string", "secret", "datetime"].includes(type.name)) return str("test");
  return undefined;
}

/** What Returns takes: the result, or for an event stream the events to send. A stream result is answered with bytes, as the transport receives them. */
function mockType(operation: Operation, prefix: string): string {
  return operation.events === undefined ? resultMockType(operation, prefix) : `[]${RUNTIME}.ServerSentEvent[${goType(operation.events, prefix)}]`;
}

function resultMockType(operation: Operation, prefix: string): string {
  return resultKind(operation) === "stream" && operation.returnsOptional !== true ? "[]byte" : resultType(operation, prefix);
}

export function emitMock(ir: Ir, header: string, pkg: string, module: string): string {
  const mockPkg = `${pkg}mock`;
  const prefix = `${pkg}.`;
  const writer = go().line(header);
  doc(writer, [`Package ${mockPkg} tests code that uses ${pkg}: a client answered by typed mocks, a fake clock and recorded events.`]);
  writer.line(`package ${mockPkg}`).line().line("import (");
  writer.indent((block) => ["sync", module, runtimeImport(module)].forEach((path) => block.line(path === module ? `${pkg} ${str(path)}` : str(path))));
  writer.line(")").line();

  doc(writer, ["Mock has one typed mock per operation, plus the transport, the fake clock and the events middleware emitted."]);
  writer.line("type Mock struct {").indent((body) => {
    body.line(`Transport *${RUNTIME}.MockTransport`);
    body.line(`Clock *${RUNTIME}.FakeClock`);
    ir.operations.forEach((operation) => body.line(`${exported(operation.name)} *${RUNTIME}.OperationMock[${mockType(operation, prefix)}]`));
    body.line("mutex sync.Mutex");
    body.line(`events []${RUNTIME}.RecordedEvent`);
  });
  writer.line("}").line();
  doc(writer, ["Events returns the events middleware emitted, in order."]);
  writer.line(`func (m *Mock) Events() []${RUNTIME}.RecordedEvent {`).indent((fn) => {
    fn.line("m.mutex.Lock()").line("defer m.mutex.Unlock()");
    fn.line(`return append([]${RUNTIME}.RecordedEvent(nil), m.events...)`);
  });
  writer.line("}").line();

  const required = configFields(ir).filter((item) => !item.optional);
  doc(writer, [`New returns a ${pkg}.Client whose calls the returned Mock answers; middleware still runs.`, "Required options left empty get placeholder values."]);
  writer.line(`func New(options ${pkg}.Options) (*${pkg}.Client, *Mock) {`).indent((fn) => {
    fn.line(`transport := ${RUNTIME}.NewMockTransport()`);
    fn.line(`mock := &Mock{Transport: transport, Clock: ${RUNTIME}.NewFakeClock(0)}`);
    required.forEach((item) => {
      const value = placeholder(item.type);
      if (item.credential === true) fn.line(`if options.${exported(item.name)} == nil {`).indent((branch) => branch.line(`options.${exported(item.name)} = ${RUNTIME}.StaticCredential("test")`)).line("}");
      else if (value !== undefined) fn.line(`if options.${exported(item.name)} == "" {`).indent((branch) => branch.line(`options.${exported(item.name)} = ${value}`)).line("}");
    });
    fn.line("listener := options.OnEvent");
    fn.line("options.OnEvent = func(name string, fields map[string]any) {").indent((inner) => {
      inner.line("mock.mutex.Lock()");
      inner.line(`mock.events = append(mock.events, ${RUNTIME}.RecordedEvent{Name: name, Fields: fields})`);
      inner.line("mock.mutex.Unlock()");
      inner.line("if listener != nil {").indent((branch) => branch.line("listener(name, fields)")).line("}");
    });
    fn.line("}");
    fn.line(`options.BaseURL = ${str(MOCK_BASE_URL)}`);
    fn.line("options.Transport = transport");
    fn.line("options.Clock = mock.Clock");
    fn.line(`client, err := ${pkg}.NewClient(options)`);
    fn.line("if err != nil {").indent((branch) => branch.line("panic(err)")).line("}");
    ir.operations.forEach((operation) => {
      const type = resultMockType(operation, prefix);
      if (operation.events !== undefined) {
        const route = `transport.Route(${str(operation.method)}, ${str(operation.path)}, nil)`;
        const text = textEvents(operation.events);
        const decode = text ? "nil" : decoder(ir, operation.events, `operations.${operation.name}.events`, prefix);
        const encode = text ? "nil" : encoderFunc(ir, operation.events, prefix);
        fn.line(`mock.${exported(operation.name)} = ${RUNTIME}.NewEventsMock[${goType(operation.events, prefix)}](${str(operation.name)}, ${route}, ${decode}, ${encode})`);
        return;
      }
      const route = `transport.Route(${str(operation.method)}, ${str(operation.path)}, nil)`;
      const kind = resultKind(operation);
      const json = kind === "json";
      const decode = json ? resultDecoder(ir, operation, operation.returns as TypeNode, prefix) : "nil";
      const encode = json ? resultEncoderFunc(ir, operation, operation.returns as TypeNode, prefix) : "nil";
      if (operation.returnsOptional === true && kind !== undefined) {
        const inner = type.slice(`${RUNTIME}.Opt[`.length, -1);
        fn.line(`mock.${exported(operation.name)} = ${RUNTIME}.NewOptionalMock[${inner}](${str(operation.name)}, ${route}, ${decode}, ${encode}, ${kind === "text"})`);
      } else if (kind === "text") {
        fn.line(`mock.${exported(operation.name)} = ${RUNTIME}.NewTextMock(${str(operation.name)}, ${route})`);
      } else {
        fn.line(`mock.${exported(operation.name)} = ${RUNTIME}.NewOperationMock[${type}](${str(operation.name)}, ${route}, ${decode}, ${encode})`);
      }
    });
    fn.line("return client, mock");
  });
  writer.line("}").line();

  doc(writer, ["Examples gives small, valid example values; change the fields a test cares about."]);
  writer.line("var Examples examples").line();
  writer.line("type examples struct{}").line();
  ir.types.forEach((named) => {
    const name = exported(named.name);
    if (named.type.kind === "object") {
      const node: ObjectType = named.type;
      doc(writer, [`${name} returns a ${name} with every required field set.`]);
      writer.line(`func (examples) ${name}() ${prefix}${name} {`).indent((fn) => {
        const fields = node.fields
          .filter((item) => !item.optional && !item.nullable)
          .map((item) => {
            const value = example(item.type, `types.${named.name}.${item.name}`, prefix, "Examples");
            return `${exported(item.name)}: ${shape(ir, named.name, item).indirect === true ? `${RUNTIME}.Ptr(${value})` : value}`;
          });
        fn.line(`return ${prefix}${name}{${fields.join(", ")}}`);
      });
      writer.line("}").line();
    } else if (named.type.kind === "oneOf") {
      const first = named.type.variants.find((variant) => variant.kind !== "ref" || !isRecursive(ir, variant.name)) ?? named.type.variants[0];
      if (first === undefined) throw new Error(`types.${named.name}: a oneOf needs a variant`);
      const value = example(first, `types.${named.name}`, prefix, "Examples");
      doc(writer, [`${name} returns a ${name} holding its first variant.`]);
      writer.line(`func (examples) ${name}() ${prefix}${name} {`).indent((fn) => {
        fn.line(`value := ${value}`);
        fn.line(`return ${prefix}${name}{${exported(variantLabel(first))}: &value}`);
      });
      writer.line("}").line();
    } else if (named.type.kind === "union") {
      const first = named.type.variants.find((variant) => !isRecursive(ir, variant.type)) ?? named.type.variants[0];
      if (first === undefined) throw new Error(`types.${named.name}: a union needs a variant`);
      doc(writer, [`${name} returns its first variant, a ${exported(first.type)}.`]);
      writer.line(`func (examples) ${name}() ${prefix}${name} {`).indent((fn) => fn.line(`return Examples.${exported(first.type)}()`)).line("}").line();
    }
  });
  return writer.toString();
}
