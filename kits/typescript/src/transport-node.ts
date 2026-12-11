// sdkloom TypeScript kit: a Node.js transport with TLS and mutual TLS (client certificate) options.

import { TransportError } from "./errors.ts";
import { collectBytes, HttpResponse } from "./http.ts";
import type { Transport } from "./transport.ts";

// @block       transport.node
// @summary     A transport for Node.js on node:https (node:http for http URLs) that takes TLS options: extra trusted CA certificates, and a client certificate and key for mutual TLS. Same contract as transport.fetch: timeouts, cancellation, non-2xx responses returned, no redirects, a successful body streamed when the caller asks. node:https is loaded on first use, so the kit still runs where it is missing (browsers) as long as this transport is not used.
// @versions    >=18
// @source      [1] https://nodejs.org/api/https.html
// @quote       [1] "HTTPS is the HTTP protocol over TLS/SSL. In Node.js this is implemented as a separate module."
// @source      [2] https://nodejs.org/api/tls.html
// @quote       [2] "ca <string> | <string[]> | <Buffer> | <Buffer[]> Optionally override the trusted CA certificates."
// @source      [3] https://nodejs.org/api/tls.html
// @quote       [3] "cert <string> | <string[]> | <Buffer> | <Buffer[]> Cert chains in PEM format."
// @source      [4] https://nodejs.org/api/tls.html
// @quote       [4] "key <string> | <string[]> | <Buffer> | <Buffer[]> | <Object[]> Private keys in PEM format."
// @retrieved   2026-12-11
// @tests       tests/transport-node.test.ts
// @requirement SDKL-HTTP-004
/** TLS settings of nodeTransport, all PEM text. Without `ca` the platform's trusted CAs are used. */
export interface TlsOptions {
  /** CA certificates to trust instead of the default ones (a private CA). */
  readonly ca?: string | readonly string[];
  /** The client certificate chain, for mutual TLS. */
  readonly cert?: string;
  /** The client certificate's private key, for mutual TLS. */
  readonly key?: string;
  /** The passphrase of an encrypted `key`. */
  readonly passphrase?: string;
}

/** The parts of node:http and node:https the transport uses. */
export interface NodeHttpModule {
  request(url: string, options: Readonly<Record<string, unknown>>, callback: (response: NodeIncoming) => void): NodeClientRequest;
}
export interface NodeIncoming {
  readonly statusCode?: number;
  readonly rawHeaders: readonly string[];
  on(event: "data", listener: (chunk: Uint8Array) => void): unknown;
  on(event: "end", listener: () => void): unknown;
  on(event: "error", listener: (error: unknown) => void): unknown;
  pause(): unknown;
  resume(): unknown;
  destroy(error?: unknown): unknown;
}
export interface NodeClientRequest {
  on(event: "error", listener: (error: unknown) => void): unknown;
  end(body?: Uint8Array): unknown;
  destroy(error?: unknown): unknown;
}

const HTTPS = "node:https";
const HTTP = "node:http";

/** Loads node:http or node:https by a computed name, so bundlers and type checkers do not require them. */
async function loadNodeModule(name: string): Promise<NodeHttpModule> {
  return (await import(name)) as NodeHttpModule;
}

function headerPairs(raw: readonly string[]): [string, string][] {
  const pairs: [string, string][] = [];
  for (let index = 0; index + 1 < raw.length; index += 2) pairs.push([raw[index] ?? "", raw[index + 1] ?? ""]);
  return pairs;
}

function tlsSettings(tls: TlsOptions): Record<string, unknown> {
  return {
    ...(tls.ca === undefined ? {} : { ca: typeof tls.ca === "string" ? tls.ca : [...tls.ca] }),
    ...(tls.cert === undefined ? {} : { cert: tls.cert }),
    ...(tls.key === undefined ? {} : { key: tls.key }),
    ...(tls.passphrase === undefined ? {} : { passphrase: tls.passphrase }),
  };
}

export function nodeTransport(tls: TlsOptions = {}, load: (name: string) => Promise<NodeHttpModule> = loadNodeModule): Transport {
  const settings = tlsSettings(tls);
  return async (request, options) => {
    if (options.signal?.aborted === true) throw new TransportError("aborted");
    const secure = request.url.startsWith("https:");
    const module = await load(secure ? HTTPS : HTTP);
    const body = request.body === undefined ? undefined : await collectBytes(request.body);
    return new Promise<HttpResponse>((resolve, reject) => {
      let reason: "network" | "timeout" | "aborted" = "network";
      let settled = false;
      let streaming = false;
      let timer: unknown;
      const cleanUp = (): void => {
        if (timer !== undefined) clearTimeout(timer);
        options.signal?.removeEventListener("abort", onAbort);
      };
      const fail = (error: unknown): void => {
        cleanUp();
        if (settled) return;
        settled = true;
        reject(error instanceof TransportError ? error : new TransportError(reason, error));
      };
      const headers: Record<string, string> = {};
      for (const [name, value] of request.headers) headers[name] = headers[name] === undefined ? value : `${headers[name]}, ${value}`;
      const outgoing = module.request(request.url, { method: request.method, headers, ...(secure ? settings : {}) }, (incoming) => {
        const status = incoming.statusCode ?? 0;
        const responseHeaders = headerPairs(incoming.rawHeaders);
        incoming.on("error", fail);
        if (options.stream === true && status >= 200 && status <= 299) {
          // The timeout covers the wait for the headers; the caller's signal still cancels the stream.
          if (timer !== undefined) clearTimeout(timer);
          streaming = true;
          settled = true;
          resolve(new HttpResponse(status, responseHeaders, streamOf(incoming, cleanUp)));
          return;
        }
        const chunks: Uint8Array[] = [];
        incoming.on("data", (chunk) => chunks.push(chunk));
        incoming.on("end", () => {
          cleanUp();
          if (settled) return;
          settled = true;
          resolve(new HttpResponse(status, responseHeaders, concat(chunks)));
        });
      });
      const onAbort = (): void => {
        reason = "aborted";
        outgoing.destroy(new TransportError("aborted"));
      };
      options.signal?.addEventListener("abort", onAbort);
      if (options.timeoutMs !== undefined) {
        timer = setTimeout(() => {
          if (streaming) return;
          reason = "timeout";
          outgoing.destroy(new TransportError("timeout"));
        }, options.timeoutMs);
      }
      outgoing.on("error", (error) => fail(error instanceof TransportError ? error : new TransportError(reason, error)));
      outgoing.end(body);
    });
  };
}

function concat(chunks: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.length, 0));
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

async function* streamOf(incoming: NodeIncoming, done: () => void): AsyncGenerator<Uint8Array> {
  const queue: Uint8Array[] = [];
  let ended = false;
  let failure: unknown;
  let wake: (() => void) | undefined;
  const notify = (): void => {
    wake?.();
    wake = undefined;
  };
  incoming.on("data", (chunk) => {
    queue.push(chunk);
    notify();
  });
  incoming.on("end", () => {
    ended = true;
    notify();
  });
  incoming.on("error", (error) => {
    failure = error;
    notify();
  });
  try {
    for (;;) {
      const next = queue.shift();
      if (next !== undefined) {
        yield next;
        continue;
      }
      if (failure !== undefined) throw new TransportError("network", failure);
      if (ended) return;
      await new Promise<void>((resolve) => {
        wake = resolve;
      });
    }
  } finally {
    done();
    if (!ended) incoming.destroy();
  }
}
// @end
