import { test } from "node:test";
import assert from "node:assert/strict";
import { portabilityIssues, portabilityReport } from "../src/portability.ts";

test("web-standard code passes and comments citing Node.js docs are ignored", () => {
  const files = new Map([
    ["src/transport.ts", 'const response = await fetch(url, { signal: AbortSignal.timeout(5) });\n * [1] https://nodejs.org/api/process.html says process.env\n'],
    ["README.md", "process.env is fine in prose"],
  ]);

  assert.deepEqual(portabilityIssues(files), []);
  assert.deepEqual(portabilityReport(files), ["typescript: web-standard APIs only; runs on Node.js, Deno, Bun, browsers and edge workers"]);
});

test("Node.js-only APIs are reported with file and line", () => {
  const files = new Map([["src/middleware.ts", 'import { readFileSync } from "node:fs";\nconst key = process.env.KEY ?? Buffer.from("x").toString();\nconst dir = __dirname;\n']]);

  assert.deepEqual(
    portabilityIssues(files).map((issue) => `${issue.line} ${issue.name}`),
    ["1 a node: import", "2 process", "2 Buffer", "3 __dirname or __filename"],
  );
  assert.equal(portabilityReport(files)[0], "typescript: 4 Node.js-only API use(s); the SDK will not run in browsers or edge workers:");
});
