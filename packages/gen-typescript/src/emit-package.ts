// package.json and src/index.ts.

import { canonicalJson, createCodeWriter, splitLines } from "@sdkloom/codegen";
import type { Ir } from "@sdkloom/ir";

export interface PackageInfo {
  readonly packageName: string;
  readonly version: string;
  readonly sdkloomVersion: string;
  readonly source: string;
  readonly nodeVersions: string;
}

export function emitPackageJson(ir: Ir, info: PackageInfo): string {
  return canonicalJson({
    name: info.packageName,
    version: info.version,
    ...(ir.doc === undefined ? {} : { description: splitLines(ir.doc).join(" ") }),
    type: "module",
    engines: { node: info.nodeVersions },
    exports: { ".": "./src/index.ts", "./testing": "./src/testing.ts" },
    files: ["src", "README.md"],
    sideEffects: false,
  });
}

export function emitIndex(header: string, webhooks = false, logic = false): string {
  const writer = createCodeWriter()
    .line(header)
    .line()
    .line('export * from "./client.ts";')
    .line('export * from "./errors.ts";')
    .line('export * from "./models.ts";')
    .line('export { ApiError, TransportError, type TransportFailure } from "./runtime/errors.ts";')
    .line('export { DecodeError, UnknownValue, type JsonObject } from "./runtime/models.ts";')
    .line('export { CredentialError, entry, type CallOptions, type Credential, type Middleware, type MiddlewareEntry, type RawResult } from "./runtime/client.ts";')
    .line('export { fetchTransport, type SendOptions, type Transport } from "./runtime/transport.ts";')
    .line('export { nodeTransport, type TlsOptions } from "./runtime/transport-node.ts";')
    .line('export { DEFAULT_RETRY_POLICY, parseRetryAfter, type RetryPolicy } from "./runtime/resilience.ts";')
    .line('export { HttpRequest, HttpResponse, type HeaderList } from "./runtime/http.ts";')
    .line('export type { ServerSentEvent } from "./runtime/sse.ts";')
    .line('export { WaitTimeoutError } from "./runtime/wait.ts";')
    .line('export { MultipartForm } from "./runtime/multipart.ts";')
    .line('export type { Clock, Context, EventFields, EventListener } from "./runtime/context.ts";')
    .line('export { formatTraceparent, logListener, newTraceparent, parseTraceparent, type Span, type SpanResult, type Traceparent, type Tracer } from "./runtime/observe.ts";');
  if (logic) writer.line('export * from "./logic.ts";');
  if (webhooks) writer.line('export * from "./webhooks.ts";').line('export { WebhookSignatureError, type WebhookHeaders } from "./runtime/webhooks.ts";');
  return writer.toString();
}
