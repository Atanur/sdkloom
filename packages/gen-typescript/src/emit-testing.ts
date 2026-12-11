// src/testing.ts: a typed mockClient() and deterministic examples for every model.

import { createCodeWriter, type CodeWriter } from "@sdkloom/codegen";
import { wireTypes, type Field, type Ir, type NamedType, type Operation } from "@sdkloom/ir";
import { clientName, configFields } from "./emit-client.ts";
import { MODEL_HELPERS } from "./emit-models.ts";
import { docComment, importLine, propertyKey, quote, usedNames } from "./naming.ts";
import { bodyKind, decoderExpr, encoderFn, exampleExpr, operationResultType, resultDecoder, resultEncoder, textEvents, tsType } from "./types.ts";
import { textResult } from "@sdkloom/ir";

const MOCK_BASE_URL = "http://mock.sdkloom.invalid";

/** The value mock clients pass for required configuration. */
function placeholder(field: Field): string {
  const type = field.type;
  if (type.kind === "enum") return quote(type.values[0] ?? "");
  if (type.kind !== "primitive") throw new Error(`config field ${field.name}: mockClient() cannot invent a ${type.kind} value`);
  if (type.name === "int" || type.name === "number") return "0";
  if (type.name === "int64") return "0n";
  if (type.name === "bool") return "false";
  if (type.name === "date") return quote("2026-01-01");
  if (type.name === "uuid") return quote("00000000-0000-4000-8000-000000000000");
  if (type.name === "string" || type.name === "secret" || type.name === "decimal" || type.name === "datetime") return quote("test");
  throw new Error(`config field ${field.name}: mockClient() cannot invent a ${type.name} value`);
}

/** Mocks for stream results answer with bytes, like the transport does. */
function mockType(operation: Operation): string {
  if (operation.events !== undefined) return `readonly ServerSentEvent<${tsType(operation.events)}>[]`;
  const kind = bodyKind(operation.returns);
  return kind === "stream" || kind === "bytes" ? "Uint8Array" : operationResultType(operation);
}

function mockExpr(operation: Operation, wired: ReadonlySet<string>): string {
  const route = `transport.route(${quote(operation.method)}, ${quote(operation.path)})`;
  if (operation.events !== undefined) {
    const check = textEvents(operation.events) ? "undefined" : decoderExpr(operation.events, `operations.${operation.name}.events`);
    const encode = encoderFn(operation.events, wired);
    return `new OperationMock<${mockType(operation)}>(${quote(operation.name)}, ${route}, ${check}, "events"${encode === undefined ? "" : `, ${encode}`})`;
  }
  if (textResult(operation)) return `new OperationMock<${mockType(operation)}>(${quote(operation.name)}, ${route}, undefined, "text")`;
  const json = bodyKind(operation.returns) === "json" && operation.returns !== undefined;
  const decoder = json && operation.returns !== undefined ? `, ${resultDecoder(operation, operation.returns)}` : "";
  const encode = json && operation.returns !== undefined ? resultEncoder(operation, operation.returns, wired) : undefined;
  // The encoder is the fifth argument: the answer's kind ("events") and, without a decoder, the decoder are skipped.
  const skipped = encode === undefined ? "" : decoder === "" ? ", undefined, undefined" : ", undefined";
  return `new OperationMock<${mockType(operation)}>(${quote(operation.name)}, ${route}${decoder}${skipped}${encode === undefined ? "" : `, ${encode}`})`;
}

function emitExamples(writer: CodeWriter, ir: Ir): void {
  const signatureOf = (named: NamedType): string => (named.type.kind === "object" ? `(overrides?: Partial<${named.name}>)` : "()");
  docComment(writer, ["Small, valid example values; pass overrides for the fields a test cares about."]);
  writer.line(`export interface ${ir.name}Examples {`).indent((body) => ir.types.forEach((named) => body.line(`${named.name}${signatureOf(named)}: ${named.name};`)));
  writer.line("}").line();

  writer.line(`export const examples: ${ir.name}Examples = {`).indent((body) => {
    for (const named of ir.types) {
      const type = named.type;
      if (type.kind === "object") {
        body.line(`${named.name}: (overrides = {}) => ({`).indent((fields) => {
          type.fields
            .filter((field) => !field.optional)
            .forEach((field) => fields.line(`${propertyKey(field.name)}: ${field.nullable ? "null" : exampleExpr(field.type, `types.${named.name}.${field.name}`)},`));
          fields.line("...overrides,");
        });
        body.line("}),");
      } else if (type.kind === "oneOf") {
        const first = type.variants[0];
        if (first === undefined) throw new Error(`types.${named.name}: a oneOf needs a variant`);
        body.line(`${named.name}: () => ${exampleExpr(first, `types.${named.name}`)},`);
      } else if (type.kind === "union") {
        const first = type.variants[0];
        if (first === undefined) throw new Error(`types.${named.name}: a union needs a variant`);
        body.line(`${named.name}: () => ({ ...examples.${first.type}(), ${propertyKey(type.discriminator)}: ${quote(first.tag)} }),`);
      }
    }
  });
  writer.line("};");
}

export function emitTesting(ir: Ir, header: string): string {
  const client = clientName(ir);
  const wired = wireTypes(ir);
  const body = createCodeWriter();
  body.line("export interface RecordedEvent {").indent((fields) => {
    fields.line("readonly name: string;");
    fields.line("readonly fields: EventFields;");
  });
  body.line("}").line();

  body.line(`export interface ${ir.name}Mock {`).indent((fields) => {
    ir.operations.forEach((operation) => fields.line(`readonly ${operation.name}: OperationMock<${mockType(operation)}>;`));
    fields.line("readonly transport: MockTransport;");
    fields.line("readonly clock: FakeClock;");
    fields.line("readonly events: readonly RecordedEvent[];");
  });
  body.line("}").line();

  body.line(`const MOCK_BASE_URL = ${quote(MOCK_BASE_URL)};`).line();
  docComment(body, [
    `Creates a ${client} whose requests are answered by typed mocks instead of the network.`,
    "Middleware still runs, the clock is fake and events are recorded, so tests exercise real SDK behaviour.",
  ]);
  body
    .line(`export function mockClient(options: Partial<${ir.name}Options> = {}): { readonly client: ${client}; readonly mock: ${ir.name}Mock } {`)
    .indent((fn) => {
      fn.line("const transport = new MockTransport();");
      fn.line("const clock = new FakeClock();");
      fn.line("const events: RecordedEvent[] = [];");
      fn.line(`const client = new ${client}({`).indent((args) => {
        configFields(ir)
          .filter((field) => !field.optional)
          .forEach((field) => args.line(`${propertyKey(field.name)}: ${placeholder(field)},`));
        args.line("...options,");
        args.line("baseUrl: MOCK_BASE_URL,");
        args.line("transport: transport.send,");
        args.line("clock,");
        args.line("onEvent: [").indent((listeners) => {
          listeners.line("(name, fields) => {").indent((listener) => listener.line("events.push({ name, fields });"));
          listeners.line("},");
          listeners.line("...([] as EventListener[]).concat(options.onEvent ?? []),");
        });
        args.line("],");
      });
      fn.line("});");
      fn.line(`const mock: ${ir.name}Mock = {`).indent((mock) => {
        ir.operations.forEach((operation) => mock.line(`${operation.name}: ${mockExpr(operation, wired)},`));
        mock.line("transport,");
        mock.line("clock,");
        mock.line("events,");
      });
      fn.line("};");
      fn.line("return { client, mock };");
    })
    .line("}")
    .line();
  emitExamples(body, ir);
  const text = body.toString();

  const writer = createCodeWriter().line(header).line();
  writer.line('import { FakeClock, MockTransport, OperationMock } from "./runtime/testing.ts";');
  writer.line('import type { EventFields, EventListener } from "./runtime/context.ts";');
  importLine(writer, "./runtime/sse.ts", [], usedNames(text, ["ServerSentEvent"]));
  importLine(writer, "./runtime/models.ts", usedNames(text, MODEL_HELPERS), []);
  importLine(writer, "./client.ts", [client], [`${ir.name}Options`]);
  const typeNames = ir.types.map((named) => named.name);
  importLine(writer, "./models.ts", usedNames(text, typeNames.flatMap((name) => [`decode${name}`, `encode${name}`])), usedNames(text, typeNames));
  writer.line().line('export { FakeClock, MockTransport, OperationMock } from "./runtime/testing.ts";').line();
  text.split("\n").forEach((line) => writer.line(line));
  return writer.toString();
}
