// <module>/webhooks.py: verify_<name>_webhook per webhook, which checks the signature (kit block webhooks.verify) and
// decodes the body into the payload type.

import type { Ir, Webhook } from "@sdkloom/ir";
import { python } from "./emit-models.ts";
import { decoder, docstring, pyType, snake, str } from "./names.ts";
import { def, preamble, typingImport, type PythonStyle } from "./style.ts";

export function webhookFunction(hook: Webhook): string {
  return `verify_${snake(hook.name)}_webhook`;
}

/** The signature as a Python dict literal (only strings, integers and nested dicts). */
function literal(value: unknown): string {
  if (typeof value === "string") return str(value);
  if (typeof value === "number") return String(value);
  const entries = Object.entries(value as Record<string, unknown>).map(([key, item]) => `${str(key)}: ${literal(item)}`);
  return `{${entries.join(", ")}}`;
}

export function emitWebhooks(ir: Ir, header: string, style: PythonStyle): string {
  const writer = preamble(python().line(header), style);
  writer.line("import time");
  typingImport(writer, style, "Any, Optional, Sequence, Union").line();
  writer.line("from ._runtime.compat import json_loads");
  writer.line("from ._runtime.models import as_boolean, as_bytes, as_date, as_datetime, as_decimal, as_enum, as_integer, as_list, as_map, as_number, as_string, as_unknown, as_uuid  # noqa: F401");
  writer.line("from ._runtime.webhooks import WebhookSignatureError, verify_webhook  # noqa: F401");
  writer.line("from .models import *  # noqa: F401,F403").line();
  for (const hook of ir.webhooks ?? []) {
    const { kind: _kind, algorithm, ...rest } = hook.signature;
    // SHA-256 is the kit's default.
    const signature = algorithm === "sha256" ? rest : { algorithm, ...rest };
    const constant = `_${snake(hook.name).toUpperCase()}_SIGNATURE`;
    writer.line().line(`${constant} = ${literal(signature)}`).line();
    const params = [["body", "Union[bytes, str]"], ["headers", "Any"], ["secret", "Union[str, Sequence[str]]"], ["now", "Optional[int]", "None"]] as const;
    writer.line().line(def(style, webhookFunction(hook), params, pyType(hook.payload))).indent((fn) => {
      docstring(fn, [
        ...(hook.doc === undefined ? [] : [hook.doc, ""]),
        `Verifies a ${hook.name} webhook and reads its body. Pass the raw body, exactly as received, and the request headers.`,
        "The secret is one string, or a list of the current and previous secrets while the sender rotates it:",
        "the webhook is accepted when any of them signed it.",
        "",
        "Raises WebhookSignatureError when the signature does not match the secret or the webhook is too old,",
        "and DecodeError when the body does not match the payload type.",
      ]);
      fn.line(`verify_webhook(${constant}, body, headers, secret, int(time.time()) if now is None else now)`);
      fn.line('text = body.decode("utf-8") if isinstance(body, bytes) else body');
      fn.line(`return (${decoder(ir, hook.payload, `webhooks.${hook.name}.payload`)})(json_loads(text), "$")`);
    });
  }
  return writer.toString();
}
