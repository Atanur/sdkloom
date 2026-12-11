// The program `sdkloom test` runs against a generated Rust SDK: it reads a plan on stdin and prints observations.
// Scenarios: a local std::net server answers as the scenario says and the program calls the operation with the
// scenario's arguments. Round-trips: every schema sample is decoded and encoded again.

import type { CodeWriter } from "@sdkloom/codegen";
import type { Ir, Operation, TypeNode } from "@sdkloom/ir";
import { configFields, kindOf, paramsType, resultKind } from "./emit-client.ts";
import { decoder, fieldDecoder, pathParamName, rust, snake, str, typeName } from "./names.ts";
import { webhookFunction } from "./emit-webhooks.ts";

function emitCall(writer: CodeWriter, ir: Ir, operation: Operation, lib: string, asynchronous: boolean): void {
  writer.line(`${str(operation.name)} => {`).indent((body) => {
    const call: string[] = [];
    operation.params
      .filter((param) => param.in === "path")
      .forEach((param) => {
        body.line(`let ${pathParamName(param.name)} = arg(&args, ${str(param.name)}, ${decoder(ir, param.type, "args")})?;`);
        call.push(param.type.kind === "primitive" && ["string", "secret", "datetime", "date", "uuid"].includes(param.type.name) || param.type.kind === "enum" ? `&${pathParamName(param.name)}` : pathParamName(param.name));
      });
    const kind = kindOf(operation.body);
    if (kind === "json") {
      body.line(`let body = arg(&args, "body", ${decoder(ir, operation.body as TypeNode, "args")})?;`);
      call.push("&body");
    } else if (kind === "multipart") {
      // A multipart body is described as parts; files are sent as UTF-8 bytes.
      body.line(`let mut body = ${lib}::MultipartForm::default();`);
      body.line('for part in match args.get("body").and_then(|value| value.get("parts")) { Some(Json::Array(items)) => items.clone(), _ => vec![] } {').indent((loop) => {
        loop.line('let text = |name: &str| part.get(name).and_then(Json::as_str).unwrap_or("").to_string();');
        loop.line('body = match part.get("filename").and_then(Json::as_str) {').indent((arms) => {
          arms.line('Some(filename) => body.file(&text("name"), filename, &text("contentType"), text("value").as_bytes()),');
          arms.line('None => body.field(&text("name"), &text("value")),');
        });
        loop.line("};");
      });
      body.line("}");
      call.push("&body");
    } else if (kind === "stream") {
      // A stream body is any reader; the client sends it as it reads it.
      body.line(`let body = std::io::Cursor::new(arg(&args, "body", as_string)?.into_bytes());`);
      call.push("body");
    } else if (kind !== undefined) {
      body.line(`let body = arg(&args, "body", as_string)?.into_bytes();`);
      call.push("&body");
    }
    const named = operation.params.filter((param) => param.in !== "path");
    if (named.length > 0) {
      body.line(`let mut params = ${lib}::${paramsType(operation)}::default();`);
      named.forEach((param) => {
        const read = `arg(&args, ${str(param.name)}, ${decoder(ir, param.type, "args")})?`;
        body.line(`if args.get(${str(param.name)}).is_some() {`).indent((branch) => branch.line(`params.${snake(param.name)} = ${param.optional ? `Some(${read})` : read};`)).line("}");
      });
      call.push("&params");
    }
    const name = snake(operation.name);
    const args = call.join(", ");
    // The async client returns futures and streams; the harness drives them with block_on.
    const run = (expression: string): string => (asynchronous ? `block_on(${expression})` : expression);
    if (operation.paginate !== undefined) {
      // all: the operation's iterator over every page.
      body.line("if all {").indent((branch) => {
        if (asynchronous) {
          branch.line(`let mut stream = client.${name}_all(${args});`);
          branch.line("let mut items = Vec::new();");
          branch.line("while let Some(item) = block_on(stream.next()) {").indent((each) => each.line("items.push(item?.to_json());")).line("}");
          branch.line("return Ok(Json::Array(items));");
          return;
        }
        branch.line(`let items: Result<Vec<_>, Error> = client.${name}_all(${args}).collect();`);
        branch.line("return Ok(Json::Array(items?.iter().map(|item| item.to_json()).collect()));");
      });
      body.line("}");
    }
    const invoke = `${run(`client.${name}(${args})`)}?`;
    if (operation.wait !== undefined) {
      // wait: <name>_and_wait polls until the work is done.
      body.line("if wait {").indent((branch) => branch.line(`return Ok(${run(`client.${name}_and_wait(${args})`)}?.to_json());`));
      body.line("}");
    }
    const result = resultKind(operation);
    const entry = 'Json::object(vec![("event", Json::String(event.event)), ("id", Json::String(event.id)), ("data", event.data.to_json())])';
    if (operation.events !== undefined && asynchronous) {
      // Server-sent events: every event the stream delivers, with its data as JSON.
      body.line(`let mut stream = client.${name}(${args});`);
      body.line("let mut events = Vec::new();");
      body.line("while let Some(event) = block_on(stream.next()) {").indent((each) => each.line("let event = event?;").line(`events.push(${entry});`)).line("}");
      body.line("Ok(Json::Array(events))");
    } else if (operation.events !== undefined) {
      // Server-sent events: every event the stream delivers, with its data as JSON.
      body.line(`let events: Result<Vec<Json>, Error> = ${invoke}.map(|event| event.map(|event| ${entry})).collect();`);
      body.line("Ok(Json::Array(events?))");
    } else if (result === undefined) body.line(`${invoke};`).line("Ok(Json::Null)");
    else if (result === "text") body.line(`Ok(${invoke}.to_json())`);
    else if (result === "stream") {
      // A stream result is a reader over the body as it arrives: read it to the end.
      body.line(`let mut reader = ${invoke};`).line("let mut data = Vec::new();");
      body.line("reader.read_to_end(&mut data).map_err(|error| Error::thrown(error.to_string()))?;");
      body.line("Ok(Json::String(String::from_utf8_lossy(&data).into_owned()))");
    } else if (result !== "json") body.line(`Ok(Json::String(String::from_utf8_lossy(&${invoke}).into_owned()))`);
    else body.line(`Ok(${invoke}.to_json())`);
  });
  writer.line("}");
}

const SERVER = `
/// Answers requests in order (the last answer repeats) and records every request.
fn serve(answers: Vec<Json>) -> (String, Arc<Mutex<Vec<Json>>>, Arc<AtomicBool>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap();
    listener.set_nonblocking(true).unwrap();
    let received = Arc::new(Mutex::new(Vec::new()));
    let stop = Arc::new(AtomicBool::new(false));
    let (seen, done) = (received.clone(), stop.clone());
    std::thread::spawn(move || {
        while !done.load(Ordering::Relaxed) {
            let stream = match listener.accept() {
                Ok((stream, _)) => stream,
                Err(_) => {
                    std::thread::sleep(std::time::Duration::from_millis(2));
                    continue;
                }
            };
            stream.set_nonblocking(false).unwrap();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut line = String::new();
            if reader.read_line(&mut line).is_err() {
                continue;
            }
            let parts: Vec<String> = line.split_whitespace().map(str::to_string).collect();
            let mut headers = Vec::new();
            let mut length = 0usize;
            let mut chunked = false;
            loop {
                let mut header = String::new();
                if reader.read_line(&mut header).unwrap_or(0) == 0 || header.trim().is_empty() {
                    break;
                }
                if let Some((name, value)) = header.split_once(':') {
                    let name = name.trim().to_ascii_lowercase();
                    if name == "content-length" {
                        length = value.trim().parse().unwrap_or(0);
                    }
                    if name == "transfer-encoding" && value.to_ascii_lowercase().contains("chunked") {
                        chunked = true;
                    }
                    headers.push((name, Json::str(value.trim())));
                }
            }
            let mut body = vec![0; length];
            let _ = reader.read_exact(&mut body);
            // A stream body arrives in chunks: a hex size line, the bytes and CRLF, until a chunk of size 0.
            while chunked {
                let mut line = String::new();
                if reader.read_line(&mut line).unwrap_or(0) == 0 {
                    break;
                }
                let size = usize::from_str_radix(line.trim().split(';').next().unwrap_or("0"), 16).unwrap_or(0);
                let mut chunk = vec![0; size + 2];
                if size == 0 || reader.read_exact(&mut chunk).is_err() {
                    let mut end = String::new();
                    let _ = reader.read_line(&mut end);
                    break;
                }
                body.extend_from_slice(&chunk[..size]);
            }
            let respond = {
                let mut list = seen.lock().unwrap();
                list.push(Json::object(vec![
                    ("method", Json::str(parts.first().map(String::as_str).unwrap_or(""))),
                    ("url", Json::str(parts.get(1).map(String::as_str).unwrap_or(""))),
                    ("headers", Json::Object(headers)),
                    ("body", Json::String(String::from_utf8_lossy(&body).into_owned())),
                ]));
                answers[(list.len() - 1).min(answers.len().saturating_sub(1))].clone()
            };
            let status = respond.get("status").and_then(Json::as_i64).unwrap_or(200);
            let payload = respond.get("text").and_then(Json::as_str).map(str::to_string).unwrap_or_else(|| respond.get("json").map(Json::to_json_string).unwrap_or_default()).into_bytes();
            let flag = |name: &str| respond.get(name).and_then(Json::as_bool).unwrap_or(false);
            // The answer may wait first (a slow server); the client may give up and close meanwhile.
            if let Some(delay) = respond.get("delayMs").and_then(Json::as_i64) {
                std::thread::sleep(std::time::Duration::from_millis(delay.max(0) as u64));
            }
            // Every answer closes its connection, so the client never reuses one this server has stopped reading.
            let mut head = format!("HTTP/1.1 {} X\\r\\nconnection: close\\r\\n", status);
            if flag("chunked") {
                head.push_str("transfer-encoding: chunked\\r\\n");
            } else if flag("truncate") {
                // Announces 16 bytes more than it sends, then closes.
                head.push_str(&format!("content-length: {}\\r\\n", payload.len() + 16));
            } else {
                head.push_str(&format!("content-length: {}\\r\\n", payload.len()));
            }
            if respond.get("json").is_some() {
                head.push_str("content-type: application/json\\r\\n");
            }
            if let Some(Json::Object(extra)) = respond.get("headers") {
                for (name, value) in extra {
                    head.push_str(&format!("{}: {}\\r\\n", name, value.as_str().unwrap_or("")));
                }
            }
            head.push_str("\\r\\n");
            let mut stream = stream;
            let _ = stream.write_all(head.as_bytes());
            if flag("chunked") {
                // Two chunks, so a reader has to join them.
                let (first, second) = payload.split_at(payload.len() / 2);
                for chunk in [first, second] {
                    if !chunk.is_empty() {
                        let _ = stream.write_all(format!("{:x}\\r\\n", chunk.len()).as_bytes());
                        let _ = stream.write_all(chunk);
                        let _ = stream.write_all(b"\\r\\n");
                    }
                }
                let _ = stream.write_all(b"0\\r\\n\\r\\n");
            } else {
                let _ = stream.write_all(&payload);
            }
        }
    });
    (format!("http://{}", address), received, stop)
}
`;

/** An executor in a few lines, for driving the async client without a runtime: parks the thread until it is woken. */
const BLOCK_ON = `
struct Unpark(std::thread::Thread);

impl std::task::Wake for Unpark {
    fn wake(self: Arc<Self>) {
        self.0.unpark();
    }
}

fn block_on<F: std::future::Future>(future: F) -> F::Output {
    let waker = std::task::Waker::from(Arc::new(Unpark(std::thread::current())));
    let mut context = std::task::Context::from_waker(&waker);
    let mut future = std::pin::pin!(future);
    loop {
        if let std::task::Poll::Ready(value) = future.as_mut().poll(&mut context) {
            return value;
        }
        std::thread::park();
    }
}
`;

export interface HarnessOptions {
  /** The SDK has an AsyncClient: scenarios whose plan says "async": true run through it. */
  readonly async?: boolean;
}

export function emitHarness(ir: Ir, lib: string, options: HarnessOptions = {}): string {
  const writer = rust().line("// Generated by sdkloom for `sdkloom test`; not part of the SDK.").line("#![allow(unused_imports, unused_variables, unused_mut, deprecated)]").line();
  writer.line(`use ${lib}::*;`).line(`use ${lib}::support::*;`);
  writer.line("use std::io::{BufRead, BufReader, Read, Write};").line("use std::net::TcpListener;").line("use std::sync::atomic::{AtomicBool, Ordering};").line("use std::sync::{Arc, Mutex};");
  SERVER.trim().split("\n").forEach((line) => writer.line(line));
  writer.line();
  if (options.async === true) {
    BLOCK_ON.trim().split("\n").forEach((line) => writer.line(line));
    writer.line();
  }

  writer.line("fn arg<T>(args: &Json, name: &str, decode: impl Fn(&Json, &str) -> Result<T, DecodeError>) -> Result<T, Error> {").indent((fn) => {
    fn.line('decode(args.get(name).unwrap_or(&Json::Null), &format!("$.args.{}", name)).map_err(|error| Error::thrown(format!("HarnessError: {}: {}", error.path, error.message)))');
  });
  writer.line("}").line();

  writer.line(`fn options(config: &Json) -> Result<${lib}::Options, Error> {`).indent((fn) => {
    fn.line(`let mut options = ${lib}::Options::default();`);
    configFields(ir).forEach((item) => {
      const read = `arg(config, ${str(item.name)}, ${fieldDecoder(ir, { type: item.type, nullable: false }, "config")})?`;
      fn.line(`if config.get(${str(item.name)}).is_some() {`).indent((branch) => branch.line(`options.${snake(item.name)} = ${item.credential === true ? (item.optional ? `Some(${lib}::Credential::from(${read}))` : `${lib}::Credential::from(${read})`) : item.optional ? `Some(${read})` : read};`)).line("}");
    });
    // The shared settings of the resilience cases: retry policy (camelCase), redirect limit, timeout (5000 ms by default).
    fn.line('if let Some(policy) = config.get("retry") {').indent((branch) => {
      branch.line(`let mut retry = ${lib}::RetryPolicy::default();`);
      branch.line('if let Some(value) = policy.get("maxRetries").and_then(Json::as_i64) { retry.max_retries = value.max(0) as u32; }');
      branch.line('if let Some(value) = policy.get("initialDelayMs").and_then(Json::as_i64) { retry.initial_delay_ms = value.max(0) as u64; }');
      branch.line('if let Some(value) = policy.get("maxDelayMs").and_then(Json::as_i64) { retry.max_delay_ms = value.max(0) as u64; }');
      branch.line('if let Some(value) = policy.get("jitter").and_then(Json::as_bool) { retry.jitter = value; }');
      branch.line('if let Some(value) = policy.get("retryNonIdempotent").and_then(Json::as_bool) { retry.retry_non_idempotent = value; }');
      branch.line('if let Some(value) = policy.get("idempotencyHeader").and_then(Json::as_str) { retry.idempotency_header = value.to_string(); }');
      branch.line('if let Some(value) = policy.get("autoIdempotencyKey").and_then(Json::as_bool) { retry.auto_idempotency_key = value; }');
      branch.line("options.retry = Some(retry);");
    }).line("}");
    fn.line('if let Some(limit) = config.get("maxRedirects").and_then(Json::as_i64) { options.max_redirects = Some(limit.max(0) as u32); }');
    fn.line('options.timeout_ms = Some(config.get("timeoutMs").and_then(Json::as_i64).unwrap_or(5000));');
    if (ir.apiVersions !== undefined) fn.line('if let Some(version) = config.get("apiVersion").and_then(Json::as_str) {').indent((branch) => branch.line("options.api_version = Some(version.to_string());")).line("}");
    fn.line("Ok(options)");
  });
  writer.line("}").line();

  const calls = options.async === true ? [false, true] : [false];
  calls.forEach((asynchronous) => {
    writer.line(`fn ${asynchronous ? "call_async" : "call"}(client: &${lib}::${asynchronous ? "AsyncClient" : "Client"}, op: &str, args: Json, all: bool, wait: bool) -> Result<Json, Error> {`).indent((fn) => {
      fn.line("match op {").indent((arms) => {
        ir.operations.forEach((operation) => emitCall(arms, ir, operation, lib, asynchronous));
        arms.line('_ => Err(Error::thrown(format!("UnknownOperation: {}", op))),');
      });
      fn.line("}");
    });
    writer.line("}").line();
  });

  writer.line("fn round_trip(name: &str, value: &Json) -> Result<Json, Error> {").indent((fn) => {
    fn.line("match name {").indent((arms) => {
      ir.types.forEach((named) => {
        arms.line(`${str(named.name)} => Ok(${lib}::${typeName(named.name)}::from_json(value, "$")?.to_json()),`);
      });
      arms.line('_ => Err(Error::thrown(format!("MissingDecoder: {}", name))),');
    });
    fn.line("}");
  });
  writer.line("}").line();

  // A webhook case: verify and read the body with the SDK's verify_<name>_webhook_at.
  writer.line("fn webhook(hook: &Json) -> Result<Json, Error> {").indent((fn) => {
    fn.line('let text = |name: &str| hook.get(name).and_then(Json::as_str).unwrap_or("").to_string();');
    fn.line('let headers: Vec<(String, String)> = match hook.get("headers") { Some(Json::Object(entries)) => entries.iter().map(|(name, value)| (name.clone(), value.as_str().unwrap_or("").to_string())).collect(), _ => vec![] };');
    // The secret is one string, or a list of them (rotation).
    fn.line('let secret: Vec<String> = match hook.get("secret") { Some(Json::Array(items)) => items.iter().map(|item| item.as_str().unwrap_or("").to_string()).collect(), _ => vec![text("secret")] };');
    fn.line('let (body, now) = (text("body"), hook.get("now").and_then(Json::as_i64).unwrap_or(0));');
    fn.line('match hook.get("name").and_then(Json::as_str).unwrap_or("") {').indent((arms) => {
      (ir.webhooks ?? []).forEach((hook) => arms.line(`${str(hook.name)} => Ok(${lib}::${webhookFunction(hook.name)}_at(body.as_bytes(), &headers, &secret, now)?.to_json()),`));
      arms.line('name => Err(Error::thrown(format!("UnknownWebhook: {}", name))),');
    });
    fn.line("}");
  });
  writer.line("}").line();

  // A logic case: call the SDK's logic function with its inputs, read from JSON.
  writer.line("fn logic(call: &Json) -> Result<Json, Error> {").indent((fn) => {
    fn.line('let args = call.get("args").cloned().unwrap_or(Json::Null);');
    fn.line("let _ = &args;");
    fn.line('match call.get("name").and_then(Json::as_str).unwrap_or("") {').indent((arms) => {
      const read: Readonly<Record<string, (name: string) => string>> = {
        int: (name) => `args.get(${str(name)}).and_then(Json::as_i64).unwrap_or(0)`,
        number: (name) => `args.get(${str(name)}).and_then(Json::as_f64).unwrap_or(0.0)`,
        bool: (name) => `args.get(${str(name)}).and_then(Json::as_bool).unwrap_or(false)`,
        string: (name) => `args.get(${str(name)}).and_then(Json::as_str).unwrap_or("")`,
      };
      (ir.logic ?? []).forEach((entry) => {
        const args = entry.input.map((field) => (read[field.type.kind === "primitive" ? field.type.name : "string"] ?? read["string"] ?? String)(field.name));
        arms.line(`${str(entry.name)} => Ok(${lib}::${snake(entry.name)}(${args.join(", ")})?.to_json()),`);
      });
      arms.line('name => Err(Error::thrown(format!("UnknownLogic: {}", name))),');
    });
    fn.line("}");
  });
  writer.line("}").line();

  writer.line("fn outcome(result: Result<Json, Error>) -> Json {").indent((fn) => {
    fn.line("match result {").indent((arms) => {
      arms.line('Ok(value) => Json::object(vec![("ok", Json::Bool(true)), ("value", value)]),');
      arms.line('Err(error) => Json::object(vec![("ok", Json::Bool(false)), ("error", Json::str(if error.to_string().starts_with("HarnessError") { "HarnessError" } else { error.name() })), ("message", Json::String(error.to_string()))]),');
    });
    fn.line("}");
  });
  writer.line("}").line();

  writer.line("fn scenario(plan: &Json) -> Json {").indent((fn) => {
    fn.line('if let Some(hook) = plan.get("webhook") {').indent((branch) => branch.line('return Json::object(vec![("id", plan.get("id").cloned().unwrap_or(Json::Null)), ("outcome", outcome(webhook(hook)))]);')).line("}");
    // A logic function fails only by throwing: reported as Error, as in every language.
    fn.line('if let Some(call) = plan.get("logic") {').indent((branch) => {
      branch.line('let result = match logic(call) { Ok(value) => outcome(Ok(value)), Err(error) => Json::object(vec![("ok", Json::Bool(false)), ("error", Json::str("Error")), ("message", Json::String(error.to_string()))]) };');
      branch.line('return Json::object(vec![("id", plan.get("id").cloned().unwrap_or(Json::Null)), ("outcome", result)]);');
    }).line("}");
    fn.line('let answers = match plan.get("answers") { Some(Json::Array(items)) if !items.is_empty() => items.clone(), _ => vec![Json::Null] };');
    fn.line("let (base, received, stop) = serve(answers);");
    fn.line('let all = plan.get("all").and_then(Json::as_bool).unwrap_or(false);');
    fn.line('let wait = plan.get("wait").and_then(Json::as_bool).unwrap_or(false);');
    fn.line('let result = options(plan.get("config").unwrap_or(&Json::Object(vec![]))).and_then(|mut settings| {').indent((inner) => {
      inner.line("settings.base_url = Some(base);");
      const invocation = (function_: string): string => `${function_}(&client, plan.get("op").and_then(Json::as_str).unwrap_or(""), plan.get("args").cloned().unwrap_or(Json::Object(vec![])), all, wait)`;
      if (options.async === true) {
        inner.line('if plan.get("async").and_then(Json::as_bool).unwrap_or(false) {').indent((branch) => {
          branch.line(`let client = ${lib}::AsyncClient::new(settings)?;`);
          branch.line(invocation("call_async"));
        });
        inner.line("} else {").indent((branch) => {
          branch.line(`let client = ${lib}::Client::new(settings)?;`);
          branch.line(invocation("call"));
        });
        inner.line("}");
        return;
      }
      inner.line(`let client = ${lib}::Client::new(settings)?;`);
      inner.line(invocation("call"));
    });
    fn.line("});");
    fn.line("stop.store(true, Ordering::Relaxed);");
    fn.line('let mut observation = Json::object(vec![("id", plan.get("id").cloned().unwrap_or(Json::Null)), ("outcome", outcome(result))]);');
    fn.line("let requests = received.lock().unwrap().clone();");
    fn.line("if let Some(first) = requests.first() {").indent((branch) => branch.line('observation.set("received", first.clone());').line('observation.set("requests", Json::Array(requests.clone()));')).line("}");
    fn.line("observation");
  });
  writer.line("}").line();

  writer.line("fn main() {").indent((fn) => {
    fn.line("let mut input = String::new();");
    fn.line("std::io::stdin().read_to_string(&mut input).unwrap();");
    fn.line('let plan = Json::parse(&input).expect("the plan is JSON");');
    fn.line('let roundtrip = plan.get("mode").and_then(Json::as_str) == Some("roundtrip");');
    fn.line('let cases = match plan.get("cases") { Some(Json::Array(items)) => items.clone(), _ => vec![] };');
    fn.line("let results: Vec<Json> = cases.iter().map(|item| {").indent((inner) => {
      inner.line("if roundtrip {").indent((branch) => {
        branch.line('Json::object(vec![("id", item.get("id").cloned().unwrap_or(Json::Null)), ("outcome", outcome(round_trip(item.get("type").and_then(Json::as_str).unwrap_or(""), item.get("value").unwrap_or(&Json::Null))))])');
      });
      inner.line("} else {").indent((branch) => branch.line("scenario(item)")).line("}");
    });
    fn.line("}).collect();");
    fn.line('print!("{}", Json::Array(results).to_json_string());');
  });
  writer.line("}");
  return writer.toString();
}
