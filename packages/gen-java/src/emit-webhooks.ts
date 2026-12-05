// <Name>Webhooks.java: verify<Name> per webhook, which checks the signature (kit block webhooks.verify) and decodes the
// body into the payload type.

import type { Ir, Webhook } from "@sdkloom/ir";
import { MODEL_IMPORTS, fileStart } from "./emit-models.ts";
import { decoder, javadoc, javaType, pascal, str } from "./names.ts";

export function webhooksClass(ir: Ir): string {
  return `${ir.name}Webhooks`;
}

export function webhookMethod(name: string): string {
  return `verify${pascal(name)}`;
}

function constant(hook: Webhook): string {
  return `${hook.name.replace(/[A-Z]/g, (letter) => `_${letter}`).toUpperCase()}_SIGNATURE`;
}

function signature(hook: Webhook): string {
  const spec = hook.signature;
  const text = (value: string | undefined): string => (value === undefined ? "null" : str(value));
  return `new Webhooks.Signature(${[
    str(spec.header), str(spec.encoding), text(spec.prefix), text(spec.separator), str(spec.signed),
    text(spec.timestamp?.header), `${String(spec.timestamp?.toleranceSeconds ?? 0)}L`, str(spec.secret), text(spec.secretPrefix),
  ].join(", ")})`;
}

export function emitWebhooks(ir: Ir, header: string, pkg: string): string {
  const name = webhooksClass(ir);
  if (ir.types.some((named) => named.name === name)) throw new Error(`type ${name} collides with the generated webhooks class; rename the model`);
  const writer = fileStart(header, pkg, [
    ...MODEL_IMPORTS,
    "java.nio.charset.StandardCharsets",
    ...["Decode", "Decoder", "Json", "Webhooks", "WebhookSignatureException"].map((item) => `${pkg}.runtime.${item}`),
  ]);
  javadoc(writer, [`Verifies the webhooks ${ir.name} sends and reads their bodies.`]);
  writer.line(`public final class ${name} {`).indent((body) => {
    for (const hook of ir.webhooks ?? []) {
      body.line(`private static final Webhooks.Signature ${constant(hook)} = ${signature(hook)};`);
    }
    body.line().line(`private ${name}() {`).line("}");
    for (const hook of ir.webhooks ?? []) {
      const type = javaType(hook.payload, `webhooks.${hook.name}.payload`);
      const method = webhookMethod(hook.name);
      body.line();
      javadoc(
        body,
        [
          ...(hook.doc === undefined ? [] : [hook.doc, ""]),
          `Verifies a ${hook.name} webhook and reads its body. Pass the raw body, exactly as received, and the request headers.`,
        ],
        ["@throws WebhookSignatureException when the signature does not match the secret or the webhook is too old or too new", `@throws ${pkg}.runtime.DecodeException when the body does not match the payload type`],
      );
      body.line(`public static ${type} ${method}(byte[] body, Map<String, String> headers, String secret) {`).indent((fn) => {
        fn.line(`return ${method}(body, headers, secret, System.currentTimeMillis() / 1000L);`);
      });
      body.line("}").line();
      javadoc(body, [`Like ${method}(body, headers, secret), with the current time in seconds given.`]);
      body.line(`public static ${type} ${method}(byte[] body, Map<String, String> headers, String secret, long nowSeconds) {`).indent((fn) => {
        fn.line(`Webhooks.verify(${constant(hook)}, body, headers, secret, nowSeconds);`);
        fn.line(`Decoder<${type}> decode = ${decoder(ir, hook.payload, `webhooks.${hook.name}.payload`)};`);
        fn.line('return decode.decode(Json.parse(new String(body, StandardCharsets.UTF_8)), "$");');
      });
      body.line("}");
    }
  });
  writer.line("}");
  return writer.toString();
}
