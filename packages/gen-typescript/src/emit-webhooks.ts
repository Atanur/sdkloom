// src/webhooks.ts: verify<Name>Webhook per webhook, which checks the signature (kit block webhooks.verify) and decodes
// the body into the payload type.

import { createCodeWriter } from "@sdkloom/codegen";
import type { Ir, Webhook } from "@sdkloom/ir";
import { docComment, pascal, usedNames } from "./naming.ts";
import { decoderExpr, tsType } from "./types.ts";

export function webhookFunction(hook: Webhook): string {
  return `verify${pascal(hook.name)}Webhook`;
}

function signatureLiteral(hook: Webhook): string {
  const { kind: _kind, algorithm, ...signature } = hook.signature;
  // SHA-256 is the kit's default.
  return JSON.stringify(algorithm === "sha256" ? signature : { algorithm, ...signature });
}

export function emitWebhooks(ir: Ir, header: string): string {
  const hooks = ir.webhooks ?? [];
  const body = createCodeWriter();
  hooks.forEach((hook) => {
    const constant = `${hook.name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toUpperCase()}_SIGNATURE`;
    body.line(`const ${constant}: WebhookSignature = ${signatureLiteral(hook)};`).line();
    docComment(body, [
      ...(hook.doc === undefined ? [] : [hook.doc, ""]),
      `Verifies a ${hook.name} webhook and reads its body. Pass the raw body, exactly as received, and the request headers.`,
      "The secret is one string, or a list of the current and previous secrets while the sender rotates it: the webhook is accepted when any of them signed it.",
      "@throws {WebhookSignatureError} when the signature does not match the secret or the webhook is too old",
      "@throws {DecodeError} when the body does not match the payload type",
    ]);
    body
      .line(`export function ${webhookFunction(hook)}(body: Uint8Array | string, headers: WebhookHeaders, secret: string | readonly string[], options: { readonly nowSeconds?: number } = {}): ${tsType(hook.payload)} {`)
      .indent((fn) => {
        fn.line(`verifyWebhook(${constant}, body, headers, secret, options.nowSeconds ?? Math.floor(Date.now() / 1000));`);
        fn.line('const text = typeof body === "string" ? body : new TextDecoder().decode(body);');
        fn.line(`return (${decoderExpr(hook.payload, `webhooks.${hook.name}.payload`)})(parseJson(text), "$");`);
      })
      .line("}")
      .line();
  });
  const text = body.toString();
  const typeNames = ir.types.map((named) => named.name);
  const writer = createCodeWriter().line(header).line();
  if (hooks.length > 0) writer.line('import { parseJson } from "./runtime/http.ts";');
  writer.line('import { verifyWebhook, type WebhookHeaders, type WebhookSignature } from "./runtime/webhooks.ts";');
  const decoders = usedNames(text, typeNames.map((name) => `decode${name}`));
  const types = usedNames(text, typeNames);
  if (decoders.length + types.length > 0) writer.line(`import { ${[...decoders, ...types.map((name) => `type ${name}`)].join(", ")} } from "./models.ts";`);
  const helpers = usedNames(text, ["asArray", "asBoolean", "asDecimal", "asEnum", "asInt64", "asInteger", "asMap", "asNumber", "asObject", "asString"]);
  if (helpers.length > 0) writer.line(`import { ${helpers.join(", ")} } from "./runtime/models.ts";`);
  writer.line();
  text.split("\n").forEach((line) => writer.line(line));
  return writer.toString().replace(/\n+$/, "\n");
}
