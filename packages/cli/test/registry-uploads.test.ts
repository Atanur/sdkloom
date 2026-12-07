// Registry uploads against fake registries on localhost: a redirect is never followed (the token would go with it), every
// multipart body gets its own boundary, and a file name cannot break out of its Content-Disposition header.

import { after, afterEach, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { Artifact } from "@sdkloom/packager";
import { centralUpload, cratesUpload, npmUpload, nugetUpload, pypiUpload, type Upload } from "../src/registries.ts";

const env = process.env as Record<string, string | undefined>;
const saved = { ...env };

interface Seen {
  readonly headers: IncomingMessage["headers"];
  readonly body: string;
}

const URL_VARIABLES = ["SDKLOOM_NPM_REGISTRY", "SDKLOOM_PYPI_URL", "SDKLOOM_MAVEN_CENTRAL_URL", "SDKLOOM_CRATES_URL", "SDKLOOM_NUGET_URL"];

let target: Server;
let targetSeen: Seen[] = [];
let origin: Server;
let originSeen: Seen[] = [];
/** What the origin registry answers: a redirect to the target, or a plain success. */
let mode: "redirect" | "ok" = "ok";
let targetUrl = "";
let originUrl = "";

function listen(server: Server): Promise<string> {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(server.address() as { readonly port: number }).port}`)));
}

function record(seen: Seen[], request: IncomingMessage, then: () => void): void {
  const chunks: Uint8Array[] = [];
  request.on("data", (chunk) => chunks.push(chunk));
  request.on("end", () => {
    const body = chunks.map((chunk) => Array.from(chunk, (byte) => String.fromCharCode(byte)).join("")).join("");
    seen.push({ headers: request.headers, body });
    then();
  });
}

before(async () => {
  target = createServer((request, response) =>
    record(targetSeen, request, () => {
      response.writeHead(200);
      response.end("{}");
    }),
  );
  origin = createServer((request, response) =>
    record(originSeen, request, () => {
      if (mode === "redirect") response.writeHead(307, { location: `${targetUrl}/stolen` });
      else response.writeHead(200);
      response.end("{}");
    }),
  );
  targetUrl = await listen(target);
  originUrl = await listen(origin);
  env["SDKLOOM_ALLOW_INSECURE_REGISTRY"] = "1";
  for (const name of URL_VARIABLES) env[name] = originUrl;
});

afterEach(() => {
  targetSeen = [];
  originSeen = [];
  mode = "ok";
});

after(async () => {
  for (const key of Object.keys(env)) if (!(key in saved)) delete env[key];
  Object.assign(env, saved);
  await Promise.all([target, origin].map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
});

const artifact = (fileName = "pkg-1.0.0.bin", bytes: Uint8Array = new TextEncoder().encode("payload")): Artifact => ({ fileName, bytes, contents: [], missing: [] });

/** Every uploader, built fresh (a registry URL is read when the upload is made). */
function uploaders(file: Artifact = artifact()): [string, Upload][] {
  return [
    ["npm", npmUpload(file, { name: "pkg", version: "1.0.0" })],
    ["pypi", pypiUpload(file, "pkg", "1.0.0")],
    ["central", centralUpload(file, "com.example:pkg:1.0.0")],
    ["crates", cratesUpload(file, { name: "pkg", vers: "1.0.0" })],
    ["nuget", nugetUpload(file, "pkg", "1.0.0")],
  ];
}

test("a registry that redirects is an error: the token never reaches the redirect target", async () => {
  mode = "redirect";
  for (const [name, upload] of uploaders()) {
    await assert.rejects(upload.send("super-secret-token"), undefined, name);
  }
  assert.equal(originSeen.length, 5, "each registry was contacted once");
  assert.equal(targetSeen.length, 0, "no redirect was followed");
});

test("without a redirect every registry gets the token it expects", async () => {
  for (const [, upload] of uploaders()) await upload.send("tok");
  assert.equal(originSeen.length, 5);
  const headers = originSeen.map((seen) => seen.headers);
  assert.equal(headers[0]?.["authorization"], "Bearer tok");
  assert.equal(headers[1]?.["authorization"], `Basic ${btoa("__token__:tok")}`);
  assert.equal(headers[2]?.["authorization"], "Bearer tok");
  assert.equal(headers[3]?.["authorization"], "tok");
  assert.equal(headers[4]?.["x-nuget-apikey"], "tok");
});

function boundaryOf(seen: Seen): string {
  const match = /^multipart\/form-data; boundary=(.+)$/.exec(String(seen.headers["content-type"]));
  assert.ok(match?.[1] !== undefined, String(seen.headers["content-type"]));
  return match[1];
}

test("every multipart upload gets its own random boundary, and the body is framed by it", async () => {
  const file = artifact("pkg-1.0.0.whl");
  for (let round = 0; round < 3; round += 1) {
    await pypiUpload(file, "pkg", "1.0.0").send("t");
    await centralUpload(file, "com.example:pkg:1.0.0").send("t");
    await nugetUpload(file, "pkg", "1.0.0").send("t");
  }

  const boundaries = originSeen.map(boundaryOf);
  assert.equal(new Set(boundaries).size, boundaries.length, boundaries.join(", "));
  originSeen.forEach((seen, index) => {
    const boundary = boundaries[index] as string;
    assert.match(boundary, /^----sdkloom-[0-9a-f]{32}$/);
    const body = seen.body;
    assert.ok(body.startsWith(`--${boundary}\r\n`) && body.endsWith(`\r\n--${boundary}--\r\n`));
  });
});

test("a file name is escaped inside its Content-Disposition header", async () => {
  const file = artifact('evil"; name="admin\\x.whl');
  await pypiUpload(file, "pkg", "1.0.0").send("t");

  const body = originSeen[0]?.body ?? "";
  assert.ok(body.includes('filename="evil\\"; name=\\"admin\\\\x.whl"'), body);
  assert.ok(!body.includes('filename="evil"'), body);
});

test("a file name with a line break is refused before anything is sent", async () => {
  for (const fileName of ["a\r\nX-Injected: 1.whl", "a\nb.whl", "a\0b.whl"]) {
    await assert.rejects(pypiUpload(artifact(fileName), "pkg", "1.0.0").send("t"), /invalid multipart field value/, JSON.stringify(fileName));
    await assert.rejects(centralUpload(artifact(fileName), "com.example:pkg:1.0.0").send("t"), /invalid multipart field value/);
    await assert.rejects(nugetUpload(artifact(fileName), "pkg", "1.0.0").send("t"), /invalid multipart field value/);
  }
  assert.equal(originSeen.length, 0);
});

test("a registry URL over cleartext HTTP is refused unless localhost is opted in", () => {
  try {
    delete env["SDKLOOM_ALLOW_INSECURE_REGISTRY"];
    for (const variable of URL_VARIABLES) {
      env[variable] = "http://127.0.0.1:9";
      assert.throws(() => uploaders(), /must use HTTPS/, variable);
      env[variable] = originUrl;
    }
    env["SDKLOOM_NPM_REGISTRY"] = "http://registry.example.test";
    env["SDKLOOM_ALLOW_INSECURE_REGISTRY"] = "1";
    assert.throws(() => uploaders(), /must use HTTPS/, "a non-localhost host stays refused even with the opt-in");
  } finally {
    env["SDKLOOM_NPM_REGISTRY"] = originUrl;
    env["SDKLOOM_ALLOW_INSECURE_REGISTRY"] = "1";
  }
});
