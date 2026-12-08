// webhooks.go: Verify<Name>Webhook per webhook, which checks the signature (kit block webhooks.verify) and decodes the
// body into the payload type.

import type { Ir, Webhook } from "@sdkloom/ir";
import { decoder, doc, exported, go, goType, RUNTIME, str, runtimeImport } from "./names.ts";

export function webhookFunction(name: string): string {
  return `Verify${exported(name)}Webhook`;
}

function signature(hook: Webhook): string {
  const spec = hook.signature;
  const fields: [string, string | undefined][] = [
    // The kit reads an empty algorithm as SHA-256.
    ["Algorithm", spec.algorithm === "sha256" ? undefined : str(spec.algorithm)],
    ["Header", str(spec.header)],
    ["Encoding", str(spec.encoding)],
    ["Prefix", spec.prefix === undefined ? undefined : str(spec.prefix)],
    ["Separator", spec.separator === undefined ? undefined : str(spec.separator)],
    ["CompositeSeparator", spec.composite === undefined ? undefined : str(spec.composite.separator)],
    ["SignatureKey", spec.composite === undefined ? undefined : str(spec.composite.signatureKey)],
    ["Signed", str(spec.signed)],
    ["TimestampHeader", spec.timestamp?.header === undefined ? undefined : str(spec.timestamp.header)],
    ["TimestampKey", spec.timestamp?.key === undefined ? undefined : str(spec.timestamp.key)],
    ["ToleranceSeconds", spec.timestamp === undefined ? undefined : String(spec.timestamp.toleranceSeconds)],
    ["Secret", str(spec.secret)],
    ["SecretPrefix", spec.secretPrefix === undefined ? undefined : str(spec.secretPrefix)],
  ];
  return `${RUNTIME}.WebhookSignature{${fields.filter(([, value]) => value !== undefined).map(([name, value]) => `${name}: ${value}`).join(", ")}}`;
}

export function emitWebhooks(ir: Ir, header: string, pkg: string, module: string): string {
  const taken = new Set(ir.types.map((named) => exported(named.name)));
  if (taken.has("WebhookSignatureError")) throw new Error("type WebhookSignatureError collides with the webhook error type; rename the model");
  const writer = go().line(header).line(`package ${pkg}`).line();
  writer.line("import (").indent((block) => block.line('"net/http"').line('"time"').line().line(str(runtimeImport(module)))).line(")").line();
  doc(writer, ["WebhookSignatureError means a webhook was not signed with the secret, or is too old or too new; match it with errors.As."]);
  writer.line(`type WebhookSignatureError = ${RUNTIME}.WebhookSignatureError`).line();
  for (const hook of ir.webhooks ?? []) {
    const name = webhookFunction(hook.name);
    const type = goType(hook.payload);
    const variable = `${hook.name.charAt(0).toLowerCase()}${exported(hook.name).slice(1)}Signature`;
    writer.line(`var ${variable} = ${signature(hook)}`).line();
    doc(writer, [
      ...(hook.doc === undefined ? [] : [hook.doc, ""]),
      `${name} verifies a ${hook.name} webhook and reads its body. Pass the raw body, exactly as received, and the request headers.`,
      "While the sender rotates its secret, pass the previous secrets after the current one: the webhook is accepted when any of them signed it.",
      "It returns *WebhookSignatureError when the signature does not match the secret or the webhook is too old or too new,",
      "and *DecodeError when the body does not match the payload type.",
    ]);
    writer.line(`func ${name}(body []byte, headers http.Header, secret string, previous ...string) (${type}, error) {`).indent((fn) => fn.line(`return ${name}At(body, headers, secret, time.Now().Unix(), previous...)`));
    writer.line("}").line();
    doc(writer, [`${name}At is ${name} with the current time, in Unix seconds, given.`]);
    writer.line(`func ${name}At(body []byte, headers http.Header, secret string, nowSeconds int64, previous ...string) (${type}, error) {`).indent((fn) => {
      fn.line(`var zero ${type}`);
      fn.line(`if err := ${RUNTIME}.VerifyWebhook(${variable}, body, headers, secret, nowSeconds, previous...); err != nil {`).indent((branch) => branch.line("return zero, err")).line("}");
      fn.line(`value, err := ${RUNTIME}.ParseJSON(body)`);
      fn.line("if err != nil {").indent((branch) => branch.line(`return zero, &${RUNTIME}.DecodeError{Path: "$", Message: err.Error()}`)).line("}");
      fn.line(`return ${decoder(ir, hook.payload, `webhooks.${hook.name}.payload`)}(value, "$")`);
    });
    writer.line("}").line();
  }
  return writer.toString();
}
