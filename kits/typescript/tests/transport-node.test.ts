// @requirement SDKL-HTTP-004
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { TransportError } from "../src/errors.ts";
import { HttpRequest } from "../src/http.ts";
import { nodeTransport, type NodeHttpModule } from "../src/transport-node.ts";

async function withServer(handler: (request: IncomingMessage, response: ServerResponse) => void, run: (baseUrl: string) => Promise<void>): Promise<void> {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  try {
    await run(`http://127.0.0.1:${port}`);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

test("sends method, headers and body over node:http and returns status, headers and body", async () => {
  await withServer(
    (request, response) => {
      const chunks: Uint8Array[] = [];
      request.on("data", (chunk) => chunks.push(chunk));
      request.on("end", () => {
        response.writeHead(201, { "x-seen": `${request.method ?? ""} ${String(request.headers["x-a"])} ${new TextDecoder().decode(chunks[0])}` });
        response.end("done");
      });
    },
    async (baseUrl) => {
      const transport = nodeTransport({ ca: "unused for http" });
      const request = new HttpRequest("POST", `${baseUrl}/x`).withHeader("x-a", "1").withBody(new TextEncoder().encode("hi"));
      const response = await transport(request, { timeoutMs: 5_000 });

      assert.equal(response.status, 201);
      assert.equal(response.header("x-seen"), "POST 1 hi");
      assert.equal(await response.text(), "done");
    },
  );
});

test("streams a successful body when asked", async () => {
  await withServer(
    (_request, response) => {
      response.writeHead(200);
      response.write("a");
      response.end("b");
    },
    async (baseUrl) => {
      const response = await nodeTransport()(new HttpRequest("GET", baseUrl), { stream: true });
      assert.equal(await response.text(), "ab");
    },
  );
});

test("reports a timeout, a cancellation and a network failure", async () => {
  await withServer(
    () => undefined,
    async (baseUrl) => {
      await assert.rejects(nodeTransport()(new HttpRequest("GET", baseUrl), { timeoutMs: 20 }), (error: unknown) => error instanceof TransportError && error.reason === "timeout");
      const controller = new AbortController();
      const pending = nodeTransport()(new HttpRequest("GET", baseUrl), { signal: controller.signal });
      setTimeout(() => controller.abort(), 20);
      await assert.rejects(pending, (error: unknown) => error instanceof TransportError && error.reason === "aborted");
    },
  );
  await assert.rejects(nodeTransport()(new HttpRequest("GET", "http://127.0.0.1:1/"), {}), (error: unknown) => error instanceof TransportError && error.reason === "network");
});

test("passes the CA, client certificate, key and passphrase to node:https for https URLs only", async () => {
  const seen: { name: string; options: Readonly<Record<string, unknown>> }[] = [];
  const fake = (name: string): Promise<NodeHttpModule> =>
    Promise.resolve({
      request: (_url, options, callback) => {
        seen.push({ name, options });
        const listeners: Record<string, (value?: unknown) => void> = {};
        return {
          on: () => undefined,
          destroy: () => undefined,
          end: () => {
            callback({
              statusCode: 204,
              rawHeaders: ["X-A", "1"],
              on: (event: string, listener: (value?: unknown) => void) => {
                listeners[event] = listener;
                if (event === "end") listener();
              },
              pause: () => undefined,
              resume: () => undefined,
              destroy: () => undefined,
            } as never);
          },
        };
      },
    });
  const transport = nodeTransport({ ca: ["CA1", "CA2"], cert: "CERT", key: "KEY", passphrase: "pw" }, fake);

  const response = await transport(new HttpRequest("GET", "https://api.test/"), {});
  await transport(new HttpRequest("GET", "http://api.test/"), {});
  assert.equal(response.status, 204);
  assert.equal(response.header("x-a"), "1");
  assert.deepEqual(seen.map((entry) => entry.name), ["node:https", "node:http"]);
  assert.deepEqual(
    { ca: seen[0]?.options["ca"], cert: seen[0]?.options["cert"], key: seen[0]?.options["key"], passphrase: seen[0]?.options["passphrase"] },
    { ca: ["CA1", "CA2"], cert: "CERT", key: "KEY", passphrase: "pw" },
  );
  assert.equal(seen[1]?.options["cert"], undefined);
});
