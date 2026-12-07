// src/webhooks.rs: verify_<name>_webhook per webhook, which checks the signature (kit block webhooks.verify) and
// decodes the body into the payload type.

import type { Ir, Webhook } from "@sdkloom/ir";
import { decoder, doc, rust, rustType, snake, str } from "./names.ts";

export function webhookFunction(name: string): string {
  return `verify_${snake(name)}_webhook`;
}

function signature(hook: Webhook): string {
  const spec = hook.signature;
  const timestamp = spec.timestamp;
  const stamp = timestamp === undefined ? "None" : `Some(${timestamp.key === undefined ? `WebhookTimestamp::Header(${str(timestamp.header ?? "")}` : `WebhookTimestamp::Parameter(${str(timestamp.key)}`}, ${String(timestamp.toleranceSeconds)}))`;
  const fields = [
    `algorithm: ${str(spec.algorithm)}`,
    `header: ${str(spec.header)}`,
    `encoding: ${str(spec.encoding)}`,
    `prefix: ${str(spec.prefix ?? "")}`,
    `separator: ${spec.separator === undefined ? "None" : `Some(${str(spec.separator)})`}`,
    `composite: ${spec.composite === undefined ? "None" : `Some((${str(spec.composite.separator)}, ${str(spec.composite.signatureKey)}))`}`,
    `signed: ${str(spec.signed)}`,
    `timestamp: ${stamp}`,
    `secret: ${str(spec.secret)}`,
    `secret_prefix: ${str(spec.secretPrefix ?? "")}`,
  ];
  return `WebhookSignature { ${fields.join(", ")} }`;
}

export function emitWebhooks(ir: Ir, header: string): string {
  const writer = rust().line(header).line("#![allow(unused_imports)]").line();
  writer.line("use crate::models::*;").line("use crate::runtime::models::*;").line("use crate::runtime::webhooks::{verify_webhook, WebhookSecrets, WebhookSignature, WebhookTimestamp};");
  writer.line("use crate::runtime::{DecodeError, Error, Json};").line("use std::time::{SystemTime, UNIX_EPOCH};").line();
  for (const hook of ir.webhooks ?? []) {
    const name = webhookFunction(hook.name);
    const type = rustType(hook.payload);
    const constant = `${snake(hook.name).toUpperCase()}_SIGNATURE`;
    writer.line(`const ${constant}: WebhookSignature = ${signature(hook)};`).line();
    doc(writer, [
      ...(hook.doc === undefined ? [] : [hook.doc, ""]),
      `Verifies a ${hook.name} webhook and reads its body. Pass the raw body, exactly as received, and the request headers`,
      "(names in any case). The secret is one string, or a list of the current and previous secrets while the sender rotates it:",
      "the webhook is accepted when any of them signed it.",
      "",
      "Fails with `Error::WebhookSignature` when the signature does not match the secret or the webhook is too old or too new,",
      "and `Error::Decode` when the body does not match the payload type.",
    ]);
    writer.line(`pub fn ${name}(body: &[u8], headers: &[(String, String)], secret: impl WebhookSecrets) -> Result<${type}, Error> {`).indent((fn) => {
      fn.line("let now = SystemTime::now().duration_since(UNIX_EPOCH).map(|elapsed| elapsed.as_secs() as i64).unwrap_or(0);");
      fn.line(`${name}_at(body, headers, secret, now)`);
    });
    writer.line("}").line();
    doc(writer, [`\`${name}\` with the current time, in Unix seconds, given.`]);
    writer.line(`pub fn ${name}_at(body: &[u8], headers: &[(String, String)], secret: impl WebhookSecrets, now_seconds: i64) -> Result<${type}, Error> {`).indent((fn) => {
      fn.line(`verify_webhook(&${constant}, body, headers, secret, now_seconds)?;`);
      fn.line('let text = std::str::from_utf8(body).map_err(|_| DecodeError::new("$", "the body is not UTF-8"))?;');
      fn.line('let value = Json::parse(text).map_err(|message| DecodeError::new("$", &message))?;');
      fn.line(`Ok((${decoder(ir, hook.payload, `webhooks.${hook.name}.payload`)})(&value, "$")?)`);
    });
    writer.line("}").line();
  }
  return writer.toString();
}
