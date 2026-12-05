// <Name>Webhooks.cs: Verify<Name> per webhook, which checks the signature (kit block webhooks.verify) and decodes the
// body into the payload type.

import type { Ir, Webhook } from "@sdkloom/ir";
import { csharp, csType, decode, doc, pascal, qualifier, str, typeName } from "./names.ts";

export function webhooksClass(ir: Ir): string {
  return `${typeName(ir.name)}Webhooks`;
}

export function webhookMethod(name: string): string {
  return `Verify${pascal(name)}`;
}

function signature(hook: Webhook): string {
  const spec = hook.signature;
  const text = (value: string | undefined): string => (value === undefined ? "null" : str(value));
  return `new WebhookSignature(${[
    str(spec.header), str(spec.encoding), text(spec.prefix), text(spec.separator), str(spec.signed),
    text(spec.timestamp?.header), `${String(spec.timestamp?.toleranceSeconds ?? 0)}L`, str(spec.secret), text(spec.secretPrefix),
  ].join(", ")})`;
}

export function emitWebhooks(ir: Ir, header: string, namespace: string): string {
  const name = webhooksClass(ir);
  if (ir.types.some((named) => typeName(named.name) === name)) throw new Error(`type ${name} collides with the generated webhooks class; rename the model`);
  const q = qualifier(ir, namespace);
  const writer = csharp().line(header).line();
  writer.line("using System;").line("using System.Collections.Generic;").line("using System.Text;").line(`using ${namespace}.Runtime;`).line();
  writer.line(`namespace ${namespace}`).line("{").indent((body) => {
    doc(body, [`Verifies the webhooks ${ir.name} sends and reads their bodies.`]);
    body.line(`public static class ${name}`).line("{").indent((members) => {
      for (const hook of ir.webhooks ?? []) members.line(`private static readonly WebhookSignature ${pascal(hook.name)}Signature = ${signature(hook)};`).line();
      for (const hook of ir.webhooks ?? []) {
        const type = q(csType(ir, hook.payload));
        doc(members, [
          ...(hook.doc === undefined ? [] : [hook.doc, ""]),
          `Verifies a ${hook.name} webhook and reads its body. Pass the raw body, exactly as received, and the request headers`,
          "(names in any case); nowSeconds defaults to the current Unix time.",
          "Throws WebhookSignatureException when the signature does not match the secret or the webhook is too old or too new,",
          "and DecodeException when the body does not match the payload type.",
        ]);
        members.line(`public static ${type} ${webhookMethod(hook.name)}(byte[] body, IEnumerable<KeyValuePair<string, string>> headers, string secret, long? nowSeconds = null)`).line("{").indent((fn) => {
          fn.line(`Webhooks.Verify(${pascal(hook.name)}Signature, body, headers, secret, nowSeconds ?? DateTimeOffset.UtcNow.ToUnixTimeSeconds());`);
          fn.line("Json value;");
          fn.line("try").line("{").indent((block) => block.line("value = Json.Parse(new UTF8Encoding(false, true).GetString(body));")).line("}");
          fn.line("catch (Exception error) when (error is SdkException || error is ArgumentException)").line("{").indent((block) => block.line('throw new DecodeException("$", error.Message);')).line("}");
          fn.line(`return ${q(decode(ir, hook.payload, `webhooks.${hook.name}.payload`, "value", '"$"'))};`);
        });
        members.line("}").line();
      }
    });
    body.line("}");
  });
  writer.line("}");
  return writer.toString().replace(/\n\n(\s*)}\n/g, "\n$1}\n");
}
