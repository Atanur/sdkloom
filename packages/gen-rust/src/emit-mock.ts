// src/mock.rs: mock_client() gives a client answered by typed mocks, a fake clock and recorded events; examples gives
// small valid values.

import { variantLabel, type Ir, type ObjectType, type Operation, type TypeNode } from "@sdkloom/ir";
import { configFields, hasCredentials, mockResultType, resultKind, textEvents } from "./emit-client.ts";
import { boxed, decoder, doc, example, fieldDecoder, pascal, rust, rustType, snake, str, typeName } from "./names.ts";

const MOCK_BASE_URL = "http://mock.sdkloom.invalid";

function placeholder(type: TypeNode): string | undefined {
  if (type.kind === "enum") return `${str(type.values[0] ?? "")}.to_string()`;
  if (type.kind === "primitive" && ["string", "secret", "datetime"].includes(type.name)) return '"test".to_string()';
  return undefined;
}

/** Fields of Mock besides the operation mocks. */
const MOCK_FIELDS = ["transport", "clock", "events"];

/** The mock's value type: the result, or for an event stream each event's data (see OperationMock::emits). */
function mockType(operation: Operation): string {
  return operation.events === undefined ? mockResultType(operation) : rustType(operation.events);
}

export function emitMock(ir: Ir, header: string, asynchronous = false): string {
  ir.operations.forEach((operation) => {
    if (MOCK_FIELDS.includes(snake(operation.name))) throw new Error(`operation ${operation.name} would clash with Mock::${snake(operation.name)} in the Rust test helpers; rename the operation`);
  });
  const writer = rust().line(header).line("//! Test helpers: a client answered by typed mocks, a fake clock, recorded events and example values.").line("#![allow(unused_imports, deprecated)]").line();
  if (asynchronous) writer.line('#[cfg(feature = "async")]').line("use crate::async_client::AsyncClient;");
  writer.line("use crate::client::{Client, Options};").line("use crate::models::*;").line("use crate::runtime::models::*;");
  writer.line("use crate::runtime::{Clock, DecodeFn, Decimal, Error, EventListener, FakeClock, Json, MockTransport, OperationMock, RecordedEvent, ToJson, Transport};");
  if (hasCredentials(ir)) writer.line("use crate::runtime::Credential;");
  writer.line("use std::collections::BTreeMap;").line("use std::sync::{Arc, Mutex};").line();

  doc(writer, ["One typed mock per operation, plus the transport, the fake clock and the events middleware emitted."]);
  writer.line("pub struct Mock {").indent((body) => {
    body.line("pub transport: Arc<MockTransport>,").line("pub clock: Arc<FakeClock>,");
    ir.operations.forEach((operation) => body.line(`pub ${snake(operation.name)}: OperationMock<${mockType(operation)}>,`));
    body.line("events: Arc<Mutex<Vec<RecordedEvent>>>,");
  });
  writer.line("}").line();
  writer.line("impl Mock {").indent((body) => {
    doc(body, ["The events middleware emitted, in order."]);
    body.line("pub fn events(&self) -> Vec<RecordedEvent> {").indent((fn) => fn.line("self.events.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).clone()")).line("}");
  });
  writer.line("}").line();

  doc(writer, ["A Client whose calls the returned Mock answers; middleware still runs. Required options left empty get placeholders."]);
  writer.line("pub fn mock_client(mut options: Options) -> (Client, Mock) {").indent((fn) => {
    fn.line("let transport = MockTransport::new();").line("let clock = FakeClock::new(0);").line("let events = Arc::new(Mutex::new(Vec::new()));");
    configFields(ir)
      .filter((item) => !item.optional)
      .forEach((item) => {
        const value = item.credential === true ? 'Credential::from("test")' : placeholder(item.type);
        if (value !== undefined) fn.line(`if options.${snake(item.name)}.is_empty() {`).indent((branch) => branch.line(`options.${snake(item.name)} = ${value};`)).line("}");
      });
    fn.line("let (log, user) = (events.clone(), options.on_event.take());");
    fn.line("let listener: EventListener = Arc::new(move |name: &str, fields: &Json| {").indent((inner) => {
      inner.line("log.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).push(RecordedEvent { name: name.to_string(), fields: fields.clone() });");
      inner.line("if let Some(user) = &user {").indent((branch) => branch.line("user(name, fields);")).line("}");
    });
    fn.line("});");
    fn.line("options.on_event = Some(listener);");
    fn.line(`options.base_url = Some(${str(MOCK_BASE_URL)}.to_string());`);
    fn.line("options.transport = Some(transport.clone() as Arc<dyn Transport>);");
    fn.line("options.clock = Some(clock.clone() as Arc<dyn Clock>);");
    fn.line('let client = Client::new(options).expect("a mock client always builds");');
    fn.line("let mock = Mock {").indent((fields) => {
      fields.line("transport: transport.clone(),").line("clock,");
      ir.operations.forEach((operation) => {
        const type = mockType(operation);
        const route = `transport.route(${str(operation.method)}, ${str(operation.path)}, None)`;
        if (operation.events !== undefined) {
          // emits() takes the events; their data is checked and written as JSON, or as text for a string stream.
          const text = textEvents(operation.events);
          const decode = text ? "None" : `Some((|v: &Json, p: &str| (${decoder(ir, operation.events, `operations.${operation.name}.events`)})(v, p)) as DecodeFn<${type}>)`;
          fields.line(`${snake(operation.name)}: OperationMock::new(${str(operation.name)}, ${route}, ${decode}, Some((|value: &${type}| value.to_json()) as fn(&${type}) -> Json)),`);
          return;
        }
        const json = resultKind(operation) === "json";
        // Casts: Some(closure) is not an Option of a function pointer until told so.
        const decode = json ? `Some((|v: &Json, p: &str| (${fieldDecoder(ir, { type: operation.returns as TypeNode, nullable: operation.returnsNullable === true }, `operations.${operation.name}.returns`)})(v, p)) as DecodeFn<${type}>)` : "None";
        const encode = json ? `Some((|value: &${type}| value.to_json()) as fn(&${type}) -> Json)` : "None";
        fields.line(`${snake(operation.name)}: OperationMock::new(${str(operation.name)}, ${route}, ${decode}, ${encode}),`);
      });
      fields.line("events,");
    });
    fn.line("};");
    fn.line("(client, mock)");
  });
  writer.line("}").line();

  if (asynchronous) {
    doc(writer, ["Like mock_client, with an AsyncClient: the mock answers on the client's worker thread, the clock is fake and events are recorded."]);
    writer.line('#[cfg(feature = "async")]').line("pub fn async_mock_client(options: Options) -> (AsyncClient, Mock) {").indent((fn) => {
      fn.line("let (client, mock) = mock_client(options);");
      fn.line("(AsyncClient::from(client), mock)");
    });
    writer.line("}").line();
  }

  doc(writer, ["Small, valid example values; change the fields a test cares about."]);
  writer.line("pub mod examples {").indent((module) => {
    module.line("use super::*;").line();
    ir.types.forEach((named) => {
      const name = typeName(named.name);
      if (named.type.kind === "object") {
        const node: ObjectType = named.type;
        doc(module, [`A ${name} with every required field set.`]);
        module.line(`pub fn ${snake(named.name)}() -> ${name} {`).indent((fn) => {
          fn.line(`${name} {`).indent((fields) => {
            node.fields.forEach((item) => {
              const value = example(item.type, `types.${named.name}.${item.name}`);
              // A field that refers back to its model is boxed (names.ts boxed()).
              fields.line(`${snake(item.name)}: ${item.optional || item.nullable ? "None" : boxed(ir, named.name, item.type) ? `std::boxed::Box::new(${value})` : value},`);
            });
            fields.line("extra_fields: Vec::new(),");
          });
          fn.line("}");
        });
        module.line("}").line();
      } else if (named.type.kind === "oneOf") {
        const first = named.type.variants[0];
        if (first === undefined) throw new Error(`types.${named.name}: a oneOf needs a variant`);
        doc(module, [`A ${name} holding its first variant.`]);
        module.line(`pub fn ${snake(named.name)}() -> ${name} {`).indent((fn) => fn.line(`${name}::${pascal(variantLabel(first))}(${example(first, `types.${named.name}`)})`)).line("}").line();
      } else if (named.type.kind === "union") {
        const first = named.type.variants[0];
        if (first === undefined) throw new Error(`types.${named.name}: a union needs a variant`);
        doc(module, [`The first variant, a ${typeName(first.type)}.`]);
        module.line(`pub fn ${snake(named.name)}() -> ${name} {`).indent((fn) => fn.line(`${name}::${pascal(first.type)}(${snake(first.type)}())`)).line("}").line();
      }
    });
  });
  writer.line("}");
  return writer.toString();
}
