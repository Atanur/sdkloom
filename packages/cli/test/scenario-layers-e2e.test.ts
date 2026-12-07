// End-to-end: a scenario asserts the wire result, the decoded result, or both, for a field sent under another name.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { run } from "../src/run.ts";
import { failedIn, passedIn } from "./matrix.ts";

// Projects live under <repo>/.tmp so that "@sdkloom/core" resolves through the workspace.
const REPO = join(import.meta.dirname, "..", "..", "..");
mkdirSync(join(REPO, ".tmp"), { recursive: true });
const root = mkdtempSync(join(REPO, ".tmp", "layers-"));
after(() => rmSync(root, { recursive: true, force: true }));

const DEFINITION = [
  'import { get, model, sdk, t } from "@sdkloom/core";',
  "",
  'const Customer = model("Customer", { id: t.string(), fullName: t.string({ wire: "full_name" }) });',
  "",
  'export default sdk("Shop", {',
  '  servers: { production: "https://shop.example.com/v1" },',
  "  operations: {",
  '    getCustomer: get("/customers/{id}", { path: { id: t.string() }, returns: Customer }),',
  "  },",
  "});",
  "",
].join("\n");

const WIRE = { id: "c1", full_name: "Ada Lovelace" };
const DECODED = { id: "c1", fullName: "Ada Lovelace" };

function scenario(id: string, expect: Record<string, unknown>, path = "/customers/c1"): void {
  const body = { id, name: id, level: "MUST", requirements: ["SHOP-CUSTOMER"], call: { op: "getCustomer", args: { id: "c1" } }, expectRequest: { method: "GET", path }, respond: { status: 200, json: WIRE }, expect };
  writeFileSync(join(root, "scenarios", `${id}.json`), JSON.stringify(body));
}

async function sdkloom(...argv: string[]): Promise<{ code: number; out: string[]; err: string[] }> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await run(argv, { cwd: root, out: (line) => out.push(line), err: (line) => err.push(line) });
  return { code, out, err };
}

/** The layers named by the problems printed for one scenario (once each, whatever the number of Node.js versions run). */
const layersOf = (out: readonly string[], id: string): string[] => [...new Set(out.filter((line) => line.includes(` ${id}: `)).map((line) => line.split(`${id}: `)[1]?.split(":")[0] ?? ""))];

test("a response with a wire alias is asserted on the wire and on the decoded SDK result", async () => {
  assert.equal((await sdkloom("init", "--empty")).code, 0);
  writeFileSync(join(root, "sdk", "index.ts"), DEFINITION);
  mkdirSync(join(root, "scenarios"), { recursive: true });
  scenario("0001-wire-only", { wire: WIRE });
  scenario("0002-decoded-only", { decoded: DECODED });
  scenario("0003-both", { wire: WIRE, decoded: DECODED });
  scenario("0004-legacy-equals", { equals: WIRE });

  const result = await sdkloom("test");

  assert.equal(result.code, 0, [...result.out, ...result.err].join("\n"));
  for (const id of ["0001-wire-only", "0002-decoded-only", "0003-both", "0004-legacy-equals"]) assert.ok(passedIn(result.out, id, "typescript"), `${id}\n${result.out.join("\n")}`);
});

test("decoded written in wire names fails, and only the decoded layer is named", async () => {
  scenario("0005-decoded-in-wire-names", { wire: WIRE, decoded: WIRE });

  const result = await sdkloom("test");
  rmSync(join(root, "scenarios", "0005-decoded-in-wire-names.json"));

  assert.equal(result.code, 1);
  assert.ok(failedIn(result.out, "0005-decoded-in-wire-names", "typescript"), result.out.join("\n"));
  assert.deepEqual(layersOf(result.out, "0005-decoded-in-wire-names"), ["decoded result"], result.out.join("\n"));
  assert.ok(result.out.some((line) => line.endsWith(`decoded result: expected result ${JSON.stringify(WIRE)}, got ${JSON.stringify(DECODED)}`)), result.out.join("\n"));
});

test("wire written in SDK names fails the wire layer, and a wrong request the request layer", async () => {
  scenario("0006-wire-in-sdk-names", { wire: DECODED, decoded: DECODED });
  scenario("0007-wrong-path", { wire: WIRE, decoded: DECODED }, "/customers/c2");

  const result = await sdkloom("test");

  assert.equal(result.code, 1);
  assert.deepEqual(layersOf(result.out, "0006-wire-in-sdk-names"), ["wire response"], result.out.join("\n"));
  assert.deepEqual(layersOf(result.out, "0007-wrong-path"), ["request"], result.out.join("\n"));
});
