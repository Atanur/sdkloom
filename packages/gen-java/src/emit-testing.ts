// <pkg>.testing: <Name>Mock (a client answered by typed mocks) and <Name>Examples (valid example values).

import { variantLabel, type Field, type Ir } from "@sdkloom/ir";
import { clientName, configFields } from "./emit-client.ts";
import { fileStart, MODEL_IMPORTS } from "./emit-models.ts";
import { camel, decoder, example, javadoc, nullableDecoder, str, wire } from "./names.ts";

const MOCK_BASE_URL = "http://mock.sdkloom.invalid";

function placeholder(item: Field): string {
  const type = item.type;
  if (type.kind === "enum") return str(type.values[0] ?? "");
  if (type.kind === "primitive") {
    if (type.name === "int" || type.name === "int64") return "0L";
    if (type.name === "number") return "0.0";
    if (type.name === "bool") return "false";
    if (type.name === "decimal") return "BigDecimal.ZERO";
    if (type.name === "string" || type.name === "secret" || type.name === "datetime") return str("test");
  }
  throw new Error(`config field ${item.name}: the mock client cannot invent a value`);
}

/** Mock methods besides the operations; an operation with one of these names would not compile. */
const MOCK_METHODS = ["client", "transport", "clock", "events", "create", "equals", "hashCode", "toString", "getClass", "wait", "notify", "notifyAll"];

export function emitMock(ir: Ir, header: string, pkg: string): string {
  const client = clientName(ir);
  const name = `${ir.name}Mock`;
  for (const operation of ir.operations) {
    if (MOCK_METHODS.includes(camel(operation.name))) throw new Error(`operation ${camel(operation.name)} collides with ${name}.${camel(operation.name)}(); rename the operation`);
  }
  const writer = fileStart(header, `${pkg}.testing`, [
    ...MODEL_IMPORTS,
    "java.util.concurrent.CopyOnWriteArrayList",
    "java.util.function.Consumer",
    `${pkg}.*`,
    ...["Decode", "FakeClock", "MockTransport", "OperationMock", "RecordedEvent"].map((runtime) => `${pkg}.runtime.${runtime}`),
  ]);
  javadoc(writer, [
    `A ${client} answered by typed mocks: middleware still runs, the clock is fake and events are recorded.`,
    "",
    `Use: ${name} mock = ${name}.create(); ${client} client = mock.client();`,
  ]);
  writer.line(`public final class ${name} {`).indent((body) => {
    body.line(`private static final String MOCK_BASE_URL = ${str(MOCK_BASE_URL)};`).line();
    body.line("private final MockTransport transport$ = new MockTransport();").line("private final FakeClock clock$ = new FakeClock();");
    body.line("private final List<RecordedEvent> events$ = new CopyOnWriteArrayList<>();");
    ir.operations.forEach((operation) => body.line(`private final OperationMock ${camel(operation.name)}$;`));
    body.line(`private final ${client} client$;`).line();
    body.line(`private ${name}(Consumer<${client}.Builder> configure) {`).indent((fn) => {
      ir.operations.forEach((operation) => {
        if (operation.events !== undefined) {
          // returns() takes the list of ServerSentEvent to send; each event's data is checked and encoded.
          const text = operation.events.kind === "primitive" && operation.events.name === "string";
          const check = text ? "null" : decoder(ir, operation.events, `operations.${operation.name}.events`);
          const encode = text ? undefined : wire(ir, operation.events, "value");
          fn.line(`${camel(operation.name)}$ = new OperationMock(${str(operation.name)}, transport$.route(${str(operation.method)}, ${str(operation.path)}), ${check}, ${encode === undefined ? "null" : `(value) -> ${encode}`}, true);`);
          return;
        }
        const decode = operation.returns !== undefined && !(operation.returns.kind === "primitive" && ["bytes", "stream"].includes(operation.returns.name))
          ? (operation.returnsNullable === true ? nullableDecoder : decoder)(ir, operation.returns, `operations.${operation.name}.returns`)
          : "null";
        const wired = operation.returns === undefined ? undefined : wire(ir, operation.returns, "value");
        const encode = wired !== undefined && operation.returnsNullable === true ? `value == null ? null : ${wired}` : wired;
        fn.line(`${camel(operation.name)}$ = new OperationMock(${str(operation.name)}, transport$.route(${str(operation.method)}, ${str(operation.path)}), ${decode}${encode === undefined ? "" : `, (value) -> ${encode}`});`);
      });
      const settings = configFields(ir).filter((item) => !item.optional).map((item) => `.${camel(item.name)}(${placeholder(item)})`);
      fn.line(`${client}.Builder builder = ${client}.builder()${settings.join("")}`).indent((chain) =>
        chain.line(".baseUrl(MOCK_BASE_URL)").line(".transport(transport$)").line(".clock(clock$)").line(".onEvent((event, fields) -> events$.add(new RecordedEvent(event, fields)));"),
      );
      fn.line("configure.accept(builder);").line("client$ = builder.build();");
    });
    body.line("}");
    body.line();
    javadoc(body, ["A mock client with placeholder configuration."]);
    body.line(`public static ${name} create() {`).indent((fn) => fn.line("return create((builder) -> { });")).line("}");
    body.line();
    javadoc(body, ["A mock client whose builder you adjust, e.g. create(b -> b.apiKey(\"sk_test\"))."]);
    body.line(`public static ${name} create(Consumer<${client}.Builder> configure) {`).indent((fn) => fn.line(`return new ${name}(configure);`)).line("}");
    body.line();
    javadoc(body, ["The client under test."]);
    body.line(`public ${client} client() {`).indent((fn) => fn.line("return client$;")).line("}");
    ir.operations.forEach((operation) => {
      body.line();
      javadoc(body, [`The mock answering ${operation.name} (${operation.method} ${operation.path}).`]);
      body.line(`public OperationMock ${camel(operation.name)}() {`).indent((fn) => fn.line(`return ${camel(operation.name)}$;`)).line("}");
    });
    body.line();
    javadoc(body, ["The transport, for raw routes and every recorded request."]);
    body.line("public MockTransport transport() {").indent((fn) => fn.line("return transport$;")).line("}");
    body.line();
    javadoc(body, ["The fake clock; it moves only when middleware sleeps or you advance it."]);
    body.line("public FakeClock clock() {").indent((fn) => fn.line("return clock$;")).line("}");
    body.line();
    javadoc(body, ["Events emitted so far, in order."]);
    body.line("public List<RecordedEvent> events() {").indent((fn) => fn.line("return Collections.unmodifiableList(new ArrayList<>(events$));")).line("}");
  });
  return writer.line("}").toString();
}

export function emitExamples(ir: Ir, header: string, pkg: string): string {
  const name = `${ir.name}Examples`;
  const writer = fileStart(header, `${pkg}.testing`, [...MODEL_IMPORTS, `${pkg}.*`]);
  javadoc(writer, ["Small, valid example values for tests; set the fields a test cares about on the returned builder."]);
  writer.line('@SuppressWarnings("deprecation")').line(`public final class ${name} {`).indent((body) => {
    body.line(`private ${name}() {`).line("}");
    for (const named of ir.types) {
      const type = named.type;
      if (type.kind === "object") {
        const required = type.fields.filter((item) => !item.optional && !item.nullable).map((item) => `.${camel(item.name)}(${example(ir, item.type, `types.${named.name}.${item.name}`)})`);
        body.line();
        javadoc(body, [`A ${named.name} builder with every required, non-nullable field set.`]);
        body.line(`public static ${named.name}.Builder ${camel(named.name)}() {`).indent((fn) => fn.line(`return ${named.name}.builder()${required.join("")};`)).line("}");
      } else if (type.kind === "oneOf") {
        const first = type.variants[0];
        if (first === undefined) throw new Error(`types.${named.name}: a oneOf needs a variant`);
        body.line();
        javadoc(body, [`A ${named.name}: the first variant, ${variantLabel(first)}.`]);
        body.line(`public static ${named.name} ${camel(named.name)}() {`).indent((fn) => fn.line(`return ${named.name}.of${variantLabel(first)}(${example(ir, first, `types.${named.name}`)});`)).line("}");
      } else if (type.kind === "union") {
        const first = type.variants[0];
        if (first === undefined) throw new Error(`types.${named.name}: a union needs a variant`);
        body.line();
        javadoc(body, [`A ${named.name}: the first variant, ${first.type}.`]);
        body.line(`public static ${named.name} ${camel(named.name)}() {`).indent((fn) => fn.line(`return ${camel(first.type)}().build();`)).line("}");
      }
    }
  });
  return writer.line("}").toString();
}
