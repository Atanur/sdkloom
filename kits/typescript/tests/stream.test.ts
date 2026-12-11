// @requirement SDKL-HTTP-014
// A stream body is sent as it is read and a stream result arrives as the server writes it: the tests interlock the two
// ends (one side waits for the other before going on), so a buffering implementation deadlocks and times out, and move
// 64 MiB through without ever holding it whole.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { callOperation, entry, type ClientRuntime, type OperationSpec } from "../src/client.ts";
import { createState, systemClock } from "../src/context.ts";
import { collectBytes, HttpRequest, StreamConsumedError } from "../src/http.ts";
import { fetchTransport } from "../src/transport.ts";

type Handler = (request: IncomingMessage, response: ServerResponse) => void;

const CHUNK = 64 * 1024;
const LARGE_CHUNKS = 1024; // 64 MiB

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

function runtime(baseUrl: string, overrides: Partial<ClientRuntime> = {}): ClientRuntime {
  return { baseUrl, transport: fetchTransport(), middleware: [], registry: {}, userMiddleware: [], clock: systemClock, state: createState(systemClock), listeners: [], timeoutMs: 10_000, ...overrides };
}

const upload: OperationSpec<undefined> = { name: "upload", method: "POST", path: "/up", params: [], body: "stream", errors: {}, use: [] };
const download: OperationSpec<AsyncIterable<Uint8Array>> = { name: "download", method: "GET", path: "/down", params: [], result: "stream", errors: {}, use: [] };

function signal(): { readonly wait: Promise<void>; readonly fire: () => void } {
  let fire: () => void = () => undefined;
  const wait = new Promise<void>((resolve) => (fire = resolve));
  return { wait, fire };
}

/** A byte that depends on its position, so a lost, repeated or reordered chunk changes the checksum. */
function chunkAt(index: number): Uint8Array {
  return new Uint8Array(CHUNK).fill(index % 251);
}

test("a stream body reaches the server before its source has produced the last chunk", async () => {
  const firstArrived = signal();
  let received = "";
  await withServer(
    (request, response) => {
      assert.equal(request.headers["transfer-encoding"], "chunked");
      assert.equal(request.headers["content-length"], undefined);
      request.on("data", (chunk: Uint8Array) => {
        received += new TextDecoder().decode(chunk);
        firstArrived.fire();
      });
      request.on("end", () => response.end());
    },
    async (baseUrl) => {
      async function* body(): AsyncGenerator<Uint8Array> {
        yield new TextEncoder().encode("first;");
        await firstArrived.wait; // buffered first, the server would never see this chunk and the call would hang
        yield new TextEncoder().encode("last");
      }
      await callOperation(runtime(baseUrl), upload, { body: body() });
    },
  );
  assert.equal(received, "first;last");
});

test("a stream result hands the first chunk over before the server has written the last", async () => {
  const firstRead = signal();
  await withServer(
    (_request, response) => {
      response.writeHead(200, { "content-type": "application/octet-stream" });
      response.write("first;");
      void firstRead.wait.then(() => response.end("last"));
    },
    async (baseUrl) => {
      const { data } = await callOperation(runtime(baseUrl), download, {});
      const parts: string[] = [];
      for await (const chunk of data) {
        parts.push(new TextDecoder().decode(chunk));
        firstRead.fire();
      }
      assert.equal(parts.join(""), "first;last");
    },
  );
});

test("64 MiB go up and come back down in chunks, never held whole", async () => {
  let uploaded = 0;
  let uploadedSum = 0;
  await withServer(
    (request, response) => {
      if (request.url === "/up") {
        request.on("data", (chunk: Uint8Array) => {
          uploaded += chunk.length;
          uploadedSum = chunk.reduce((sum, byte) => (sum + byte) % 65_521, uploadedSum);
        });
        request.on("end", () => response.end());
        return;
      }
      response.writeHead(200);
      let index = 0;
      const pump = (): void => {
        while (index < LARGE_CHUNKS) {
          const more = response.write(chunkAt(index));
          index += 1;
          if (!more) {
            response.once("drain", pump);
            return;
          }
        }
        response.end();
      };
      pump();
    },
    async (baseUrl) => {
      const expectedSum = Array.from({ length: LARGE_CHUNKS }, (_, index) => ((index % 251) * CHUNK) % 65_521).reduce((sum, part) => (sum + part) % 65_521, 0);
      async function* body(): AsyncGenerator<Uint8Array> {
        for (let index = 0; index < LARGE_CHUNKS; index += 1) yield chunkAt(index);
      }
      await callOperation(runtime(baseUrl), upload, { body: body() });
      assert.equal(uploaded, LARGE_CHUNKS * CHUNK);
      assert.equal(uploadedSum, expectedSum);

      const { data } = await callOperation(runtime(baseUrl), download, {});
      let downloaded = 0;
      let downloadedSum = 0;
      let largest = 0;
      for await (const chunk of data) {
        downloaded += chunk.length;
        largest = Math.max(largest, chunk.length);
        downloadedSum = chunk.reduce((sum, byte) => (sum + byte) % 65_521, downloadedSum);
      }
      assert.equal(downloaded, LARGE_CHUNKS * CHUNK);
      assert.equal(downloadedSum, expectedSum);
      assert.ok(largest < LARGE_CHUNKS * CHUNK, `the body came as one ${largest}-byte chunk`);
    },
  );
});

test("a one-shot stream body sent twice (a retry) is refused instead of sent empty", async () => {
  await withServer(
    (request, response) => {
      request.on("data", () => undefined);
      request.on("end", () => response.writeHead(503).end());
    },
    async (baseUrl) => {
      const retry = entry("retry", async (request, next) => {
        await next(request);
        return next(request);
      }, undefined);
      async function* body(): AsyncGenerator<Uint8Array> {
        yield new TextEncoder().encode("once");
      }
      await assert.rejects(callOperation(runtime(baseUrl, { middleware: [retry] }), upload, { body: body() }), (error: unknown) => error instanceof StreamConsumedError);
    },
  );
});

test("a stream body that starts over on each iteration can be sent again", async () => {
  const replayable: AsyncIterable<Uint8Array> = {
    async *[Symbol.asyncIterator](): AsyncGenerator<Uint8Array> {
      yield new TextEncoder().encode("again");
    },
  };
  assert.deepEqual(await collectBytes(replayable), new TextEncoder().encode("again"));
  assert.deepEqual(await collectBytes(replayable), new TextEncoder().encode("again"));
  const request = new HttpRequest("POST", "http://example.test/", [], replayable);
  assert.throws(() => request.text(), /stream/);
});

test("an error from the body's own source is passed on as it is", async () => {
  await withServer(
    (request, response) => {
      request.on("data", () => undefined);
      request.on("end", () => response.end());
    },
    async (baseUrl) => {
      const broken = new Error("disk read failed");
      async function* body(): AsyncGenerator<Uint8Array> {
        yield new TextEncoder().encode("part");
        throw broken;
      }
      await assert.rejects(callOperation(runtime(baseUrl), upload, { body: body() }), (error: unknown) => error === broken);
    },
  );
});
