// @requirement SDKL-HTTP-004
// @requirement SDKL-HTTP-014
// @requirement SDKL-HTTP-015
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { TransportError } from "../src/errors.ts";
import { HttpRequest } from "../src/http.ts";
import { fetchTransport } from "../src/transport.ts";

type Handler = (request: IncomingMessage, response: ServerResponse) => void;

async function withServer(handler: Handler, run: (baseUrl: string) => Promise<void>): Promise<void> {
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

function reason(expected: TransportError["reason"]): (error: unknown) => boolean {
  return (error) => error instanceof TransportError && error.reason === expected;
}

test("sends method, headers and body; returns status, headers and body", async () => {
  await withServer(
    (request, response) => {
      const chunks: Uint8Array[] = [];
      request.on("data", (chunk: Uint8Array) => chunks.push(chunk));
      request.on("end", () => {
        response.writeHead(201, { "x-echo": String(request.headers["x-test"]), "x-method": String(request.method) });
        response.end(`got:${chunks.map((chunk) => new TextDecoder().decode(chunk)).join("")}`);
      });
    },
    async (baseUrl) => {
      const request = new HttpRequest("POST", `${baseUrl}/echo`, [["x-test", "1"]], new TextEncoder().encode("hi"));
      const response = await fetchTransport()(request, {});

      assert.equal(response.status, 201);
      assert.equal(response.header("x-echo"), "1");
      assert.equal(response.header("x-method"), "POST");
      assert.equal(await response.text(), "got:hi");
    },
  );
});

test("collects a stream body before sending it", async () => {
  async function* body(): AsyncGenerator<Uint8Array> {
    yield new TextEncoder().encode("a");
    yield new TextEncoder().encode("b");
  }
  await withServer(
    (request, response) => {
      const chunks: Uint8Array[] = [];
      request.on("data", (chunk: Uint8Array) => chunks.push(chunk));
      request.on("end", () => response.end(chunks.map((chunk) => new TextDecoder().decode(chunk)).join("")));
    },
    async (baseUrl) => {
      const response = await fetchTransport()(new HttpRequest("PUT", `${baseUrl}/`, [], body()), {});
      assert.equal(await response.text(), "ab");
    },
  );
});

test("reports a timeout", async () => {
  await withServer(
    () => {
      /* never answers */
    },
    async (baseUrl) => {
      await assert.rejects(fetchTransport()(new HttpRequest("GET", `${baseUrl}/slow`), { timeoutMs: 50 }), reason("timeout"));
    },
  );
});

test("reports a cancellation", async () => {
  await withServer(
    () => {
      /* never answers */
    },
    async (baseUrl) => {
      const controller = new AbortController();
      const pending = fetchTransport()(new HttpRequest("GET", `${baseUrl}/slow`), { signal: controller.signal });
      controller.abort();
      await assert.rejects(pending, reason("aborted"));
      await assert.rejects(fetchTransport()(new HttpRequest("GET", `${baseUrl}/slow`), { signal: controller.signal }), reason("aborted"));
    },
  );
});

test("reports a network failure", async () => {
  await assert.rejects(fetchTransport()(new HttpRequest("GET", "http://127.0.0.1:1/"), {}), reason("network"));
});

test("stream: a successful body arrives chunk by chunk, past the timeout; an error body is still read whole", async () => {
  let release: () => void = () => undefined;
  const later = new Promise<void>((resolve) => (release = resolve));
  await withServer(
    (request, response) => {
      if (request.url === "/missing") {
        response.writeHead(404, { "content-type": "application/json" });
        response.end('{"error":"no"}');
        return;
      }
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write("data: one\n\n");
      void later.then(() => response.end("data: two\n\n"));
    },
    async (baseUrl) => {
      // The timeout covers the headers; the body then arrives after it. Generous margins keep this stable on a busy
      // machine: the headers come within 250 ms, the rest only after 400.
      const streamed = await fetchTransport()(new HttpRequest("GET", `${baseUrl}/events`), { stream: true, timeoutMs: 250 });
      const chunks = streamed.chunks();
      const first = await chunks.next();
      await new Promise<void>((resolve) => setTimeout(() => resolve(), 400));
      release();
      const rest: string[] = [];
      for await (const chunk of chunks) rest.push(new TextDecoder().decode(chunk));
      const missing = await fetchTransport()(new HttpRequest("GET", `${baseUrl}/missing`), { stream: true });

      assert.equal(new TextDecoder().decode(first.value ?? new Uint8Array()), "data: one\n\n");
      assert.equal(rest.join(""), "data: two\n\n");
      assert.deepEqual([missing.status, await missing.json()], [404, { error: "no" }]);
    },
  );
});

test("never follows a redirect: the 3xx and its Location come back as they are", async () => {
  let requests = 0;
  await withServer(
    (_request, response) => {
      requests += 1;
      response.writeHead(302, { location: "/elsewhere" });
      response.end();
    },
    async (baseUrl) => {
      const response = await fetchTransport()(new HttpRequest("GET", `${baseUrl}/start`), {});

      assert.equal(response.status, 302);
      assert.equal(response.header("location"), "/elsewhere");
      assert.equal(requests, 1);
    },
  );
});

test("a body shorter than its Content-Length is a network failure", async () => {
  await withServer(
    (request, response) => {
      response.writeHead(200, { "content-length": "100" });
      response.write("short");
      setTimeout(() => request.socket.destroy(), 10);
    },
    async (baseUrl) => {
      await assert.rejects(fetchTransport()(new HttpRequest("GET", `${baseUrl}/cut`), {}), reason("network"));
    },
  );
});
