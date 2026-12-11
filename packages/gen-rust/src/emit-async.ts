// src/async_client.rs: AsyncClient, the same operations as Client returning futures and streams that run the blocking
// client on threads (kit blocks aio.blocking and aio.stream).

import type { CodeWriter } from "@sdkloom/codegen";
import { pagedItems, type Ir, type Operation } from "@sdkloom/ir";
import { argumentsOf, resultType, signature } from "./emit-client.ts";
import { doc, rust, rustType, snake, str } from "./names.ts";

const MODULE_DOC = [
  "//! The async client: the operations of `Client` as futures that any executor can await.",
  "//!",
  "//! The standard library has no executor and no async I/O, so nothing here is non-blocking: each call runs the blocking",
  "//! `Client` (same middleware, same transport) on a thread of its own and wakes the awaiting task when it is done. A",
  "//! call starts when its future is first polled, and dropping the future does not stop a call already started.",
  "//! An event stream or a paginated iteration holds one thread while it is open; it reads one item per `next().await`",
  "//! and stops when it is dropped. For more concurrency than threads allow, give `Options::transport` an async-capable",
  "//! `Transport` and use `Client` directly.",
  "//!",
  "//! ```ignore",
  "//! // With tokio (a dependency of your program, not of this crate):",
  "//! let client = AsyncClient::new(Options::default())?;",
  "//! let payment = client.get_payment(\"pay_1\").await?;",
  "//! let mut pages = client.list_payments_all(&ListPaymentsParams::default());",
  "//! while let Some(item) = pages.next().await {",
  "//!     println!(\"{}\", item?.id);",
  "//! }",
  "//! ```",
];

/** The arguments the call needs once they are owned: `let id = id.to_owned();` for each borrowed one. */
function owned(writer: CodeWriter, operation: Operation): string {
  const all = argumentsOf(operation);
  all.filter((item) => item.type.startsWith("&")).forEach((item) => writer.line(`let ${item.name} = ${item.name}.to_owned();`));
  return all.map((item) => (item.type.startsWith("&") ? `&${item.name}` : item.name)).join(", ");
}

function method(writer: CodeWriter, operation: Operation, name: string, returns: string, docLines: readonly string[], body: (call: string, fn: CodeWriter) => void): void {
  const { declaration } = signature(operation);
  doc(writer, docLines);
  if (operation.deprecated !== undefined) writer.line(`#[deprecated(note = ${str(operation.deprecated)})]`);
  writer.line(`pub fn ${name}(${declaration}) -> ${returns} {`).indent((fn) => {
    fn.line("let client = self.client.clone();");
    body(owned(fn, operation), fn);
  });
  writer.line("}").line();
}

function operationMethods(writer: CodeWriter, ir: Ir, operation: Operation): void {
  const name = snake(operation.name);
  const synchronous = `\`Client::${name}\``;
  if (operation.events !== undefined) {
    method(writer, operation, name, `AsyncStream<Result<ServerSentEvent<${rustType(operation.events)}>, Error>>`, [`${synchronous} as a stream: \`while let Some(event) = stream.next().await { let event = event?; … }\`. The request is sent when the first event is awaited; drop the stream to stop.`], (call, fn) => {
      fn.line("AsyncStream::new(move |sink| match client." + name + `(${call}) {`).indent((arms) => {
        arms.line("Ok(stream) => {").indent((loop) => loop.line("for event in stream {").indent((each) => each.line("if !sink.send(event) {").indent((stop) => stop.line("break;")).line("}")).line("}")).line("}");
        arms.line("Err(error) => {").indent((fail) => fail.line("sink.send(Err(error));")).line("}");
      });
      fn.line("})");
    });
  } else {
    method(writer, operation, name, `Blocking<Result<${resultType(operation)}, Error>>`, [`${synchronous} as a future.`], (call, fn) => fn.line(`Blocking::new(move || client.${name}(${call}))`));
  }
  if (operation.paginate !== undefined) {
    const { item } = pagedItems(ir, operation);
    method(writer, operation, `${name}_all`, `AsyncStream<Result<${rustType(item)}, Error>>`, [`\`Client::${name}_all\` as a stream: \`while let Some(item) = stream.next().await { let item = item?; … }\`. A page is fetched only when the one before it is used up.`], (call, fn) => {
      fn.line("AsyncStream::new(move |sink| {").indent((inner) => {
        inner.line(`for item in client.${name}_all(${call}) {`).indent((each) => each.line("if !sink.send(item) {").indent((stop) => stop.line("break;")).line("}")).line("}");
      });
      fn.line("})");
    });
  }
  if (operation.wait !== undefined) {
    method(writer, operation, `${name}_and_wait`, `Blocking<Result<${resultType(operation)}, Error>>`, [`\`Client::${name}_and_wait\` as a future; the polling and the waiting happen on one thread, on the client's clock.`], (call, fn) =>
      fn.line(`Blocking::new(move || client.${name}_and_wait(${call}))`),
    );
  }
}

export function emitAsyncClient(ir: Ir, header: string): string {
  const writer = rust().line(header);
  MODULE_DOC.forEach((line) => writer.line(line));
  writer.line("#![allow(unused_imports, deprecated)]").line();
  writer.line("use crate::client::*;").line("use crate::models::*;").line("use crate::runtime::models::*;");
  writer.line("use crate::runtime::{AsyncStream, Blocking, BodyStream, Decimal, Error, Json, MultipartForm, ServerSentEvent};").line();
  doc(writer, ["Wraps a Client; clone it freely (it is cheap)."]);
  writer.line("#[derive(Clone)]").line("pub struct AsyncClient {").indent((body) => body.line("client: Client,")).line("}").line();
  writer.line("impl From<Client> for AsyncClient {").indent((body) => {
    body.line("fn from(client: Client) -> AsyncClient {").indent((fn) => fn.line("AsyncClient { client }")).line("}");
  });
  writer.line("}").line();
  writer.line("impl AsyncClient {").indent((body) => {
    doc(body, ["Builds the client like `Client::new`."]);
    body.line("pub fn new(options: Options) -> Result<AsyncClient, Error> {").indent((fn) => fn.line("Ok(AsyncClient { client: Client::new(options)? })")).line("}").line();
    doc(body, ["The blocking client this one runs, e.g. for `raw()`."]);
    body.line("pub fn client(&self) -> &Client {").indent((fn) => fn.line("&self.client")).line("}").line();
    ir.operations.forEach((operation) => operationMethods(body, ir, operation));
  });
  writer.line("}");
  return writer.toString();
}
