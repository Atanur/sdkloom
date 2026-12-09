// Running a command over the SDKs of a workspace, with stubs for the SDK run: selection, tagging, partial failure.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Io } from "../src/io.ts";
import { forwardedArgs, runInWorkspace, runMembers, selectMembers } from "../src/workspace-run.ts";
import { parseWorkspace } from "../src/workspace.ts";

const WORKSPACE = parseWorkspace({ sdks: { pets: { root: "pets" }, orders: { root: "orders" }, billing: { root: "billing" } } }, "/ws", "sdkloom.workspace.json");
const [PETS, ORDERS] = WORKSPACE.members;

function capture(cwd = "/ws"): { io: Io; out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return { io: { cwd, out: (line) => out.push(line), err: (line) => err.push(line) }, out, err };
}

test("--sdk picks SDKs in manifest order, once each, and an unknown name lists the real ones", () => {
  assert.deepEqual(selectMembers(WORKSPACE, []).map((member) => member.name), ["pets", "orders", "billing"]);
  assert.deepEqual(selectMembers(WORKSPACE, ["billing", "pets", "billing"]).map((member) => member.name), ["pets", "billing"]);
  assert.throws(() => selectMembers(WORKSPACE, ["pets", "cart"]), /--sdk cart is not an SDK of sdkloom\.workspace\.json; it has: pets, orders, billing/);
});

test("every SDK runs in its own directory and every line it prints names it", async () => {
  const { io, out } = capture();
  const cwds: string[] = [];

  const code = await runMembers("build", WORKSPACE.members, io, async (sdkIo, member) => {
    cwds.push(sdkIo.cwd);
    sdkIo.out(`built ${member.name}`);
    sdkIo.out("");
    return 0;
  });

  assert.equal(code, 0);
  assert.deepEqual(cwds, ["pets", "orders", "billing"].map((name) => resolve("/ws", name)));
  assert.deepEqual(out, ["▶ pets: build", "[pets] built pets", "[pets]", "▶ orders: build", "[orders] built orders", "[orders]", "▶ billing: build", "[billing] built billing", "[billing]", "", "✓ pets", "✓ orders", "✓ billing", "workspace build passed: 3 SDKs"]);
});

test("a failing SDK does not stop the others, and the report names the SDK and its target", async () => {
  const { io, out, err } = capture();
  const ran: string[] = [];

  const code = await runMembers("test", WORKSPACE.members, io, async (sdkIo, member) => {
    ran.push(member.name);
    if (member.name === "pets") {
      sdkIo.err("python-py27: scenario 0001-get-pet failed");
      return 1;
    }
    if (member.name === "billing") throw new Error("typescript@24: kaboom");
    return 0;
  });

  assert.equal(code, 1);
  assert.deepEqual(ran, ["pets", "orders", "billing"]);
  assert.deepEqual(err, [
    "[pets] python-py27: scenario 0001-get-pet failed",
    "[billing] typescript@24: kaboom",
    "test failed for pets (exit 1)",
    "  [pets] python-py27: scenario 0001-get-pet failed",
    "test failed for billing (exit 1)",
    "  [billing] typescript@24: kaboom",
  ]);
  assert.deepEqual(out.slice(-4), ["✗ pets", "✓ orders", "✗ billing", "workspace test failed: 2 of 3 SDKs (pets, billing)"]);
});

test("an SDK that fails without printing an error is still listed as failed", async () => {
  const { io, out, err } = capture();

  const code = await runMembers("diff", [PETS!, ORDERS!], io, async (_sdkIo, member) => (member.name === "orders" ? 1 : 0));

  assert.equal(code, 1);
  assert.deepEqual(err, ["diff failed for orders (exit 1)"]);
  assert.equal(out.at(-1), "workspace diff failed: 1 of 2 SDKs (orders)");
});

test("a usage error stops the run at the first SDK: every SDK would answer it the same way", async () => {
  const { io, out } = capture();
  const ran: string[] = [];

  const code = await runMembers("diff", WORKSPACE.members, io, async (sdkIo, member) => {
    ran.push(member.name);
    sdkIo.err("--fail-on must be major, minor or patch, not x");
    return 2;
  });

  assert.equal(code, 2);
  assert.deepEqual(ran, ["pets"]);
  assert.ok(!out.some((line) => line.startsWith("workspace")));
});

test("the SDK flag is not forwarded, and paths a flag names stay relative to where the command was typed", () => {
  assert.deepEqual(forwardedArgs(["build", "--sdk", "pets", "--check", "--sdk=orders"], "/ws"), ["build", "--check"]);
  assert.deepEqual(forwardedArgs(["diff", "--baseline", "dist/api.json", "--against=main"], "/ws"), ["diff", "--baseline", resolve("/ws", "dist/api.json"), "--against=main"]);
  assert.deepEqual(forwardedArgs(["test", "--gate=policy.json"], "/ws"), ["test", `--gate=${resolve("/ws", "policy.json")}`]);
});

const base = mkdtempSync(join(tmpdir(), "sdkloom-workspace-run-"));
after(() => rmSync(base, { recursive: true, force: true }));
const root = join(base, "ws");
mkdirSync(root, { recursive: true });
writeFileSync(join(root, "sdkloom.workspace.json"), JSON.stringify({ sdks: { pets: { root: "pets" }, orders: { root: "orders" } } }));

interface Call {
  readonly argv: readonly string[];
  readonly cwd: string;
}

async function inWorkspace(request: { command?: string; argv: readonly string[]; sdks?: readonly string[]; singleSdk?: boolean }, cwd = root, codes: Record<string, number> = {}): Promise<{ code: number | undefined; calls: Call[]; out: string[]; err: string[] }> {
  const { io, out, err } = capture(cwd);
  const calls: Call[] = [];
  const code = await runInWorkspace({ command: request.command, argv: request.argv, sdks: request.sdks ?? [], singleSdk: request.singleSdk ?? false }, io, async (argv, sdkIo) => {
    calls.push({ argv, cwd: sdkIo.cwd });
    return codes[sdkIo.cwd.split(/[\\/]/).at(-1) ?? ""] ?? 0;
  });
  return { code, calls, out, err };
}

test("in a workspace root a command runs for every SDK; --sdk narrows it", async () => {
  const all = await inWorkspace({ command: "build", argv: ["build", "--check"] });
  const one = await inWorkspace({ command: "build", argv: ["build", "--sdk", "orders"], sdks: ["orders"] });

  assert.equal(all.code, 0);
  assert.deepEqual(all.calls, [{ argv: ["build", "--check"], cwd: join(root, "pets") }, { argv: ["build", "--check"], cwd: join(root, "orders") }]);
  assert.deepEqual(one.calls, [{ argv: ["build"], cwd: join(root, "orders") }]);
});

test("commands outside build, test, verify, diff and publish are left alone, and a project directory is no workspace", async () => {
  assert.equal((await inWorkspace({ command: "doctor", argv: ["doctor"] })).code, undefined);
  assert.equal((await inWorkspace({ command: "build", argv: ["build"] }, base)).code, undefined);
});

test("--sdk outside a workspace, with an unknown SDK or with another command is a usage error", async () => {
  const outside = await inWorkspace({ command: "build", argv: ["build", "--sdk", "pets"], sdks: ["pets"] }, base);
  const unknown = await inWorkspace({ command: "build", argv: ["build", "--sdk", "cart"], sdks: ["cart"] });
  const other = await inWorkspace({ command: "doctor", argv: ["doctor", "--sdk", "pets"], sdks: ["pets"] });

  assert.equal(outside.code, 2);
  assert.match(outside.err[0] ?? "", /--sdk needs a workspace/);
  assert.equal(unknown.code, 2);
  assert.match(unknown.err[0] ?? "", /--sdk cart is not an SDK of sdkloom\.workspace\.json; it has: pets, orders/);
  assert.equal(other.code, 2);
  assert.match(other.err[0] ?? "", /--sdk selects an SDK of a workspace for build, test, verify, diff, publish/);
  assert.deepEqual([outside.calls, unknown.calls, other.calls], [[], [], []]);
});

test("--json, --sarif and --baseline need exactly one SDK, and then run it plain", async () => {
  const many = await inWorkspace({ command: "diff", argv: ["diff", "--json"], singleSdk: true });
  const one = await inWorkspace({ command: "diff", argv: ["diff", "--json", "--sdk", "pets", "--baseline", "api.json"], sdks: ["pets"], singleSdk: true });

  assert.equal(many.code, 2);
  assert.match(many.err[0] ?? "", /works on one SDK; pick it with --sdk <name> \(pets, orders\)/);
  assert.equal(one.code, 0);
  assert.deepEqual(one.calls, [{ argv: ["diff", "--json", "--baseline", resolve(root, "api.json")], cwd: join(root, "pets") }]);
  assert.deepEqual(one.out, []);
});

test("a workspace run exits 1 when an SDK fails, after running them all", async () => {
  const result = await inWorkspace({ command: "verify", argv: ["verify"] }, root, { pets: 1 });

  assert.equal(result.code, 1);
  assert.equal(result.calls.length, 2);
  assert.ok(result.out.includes("✗ pets") && result.out.includes("✓ orders"));
});

test("a broken manifest fails the command with its name", async () => {
  const broken = join(base, "broken");
  mkdirSync(broken, { recursive: true });
  writeFileSync(join(broken, "sdkloom.workspace.json"), JSON.stringify({ sdks: { pets: { root: ".." } } }));

  const result = await inWorkspace({ command: "build", argv: ["build"] }, broken);

  assert.equal(result.code, 1);
  assert.match(result.err[0] ?? "", /^sdkloom\.workspace\.json: sdks\.pets\.root escapes/);
  assert.deepEqual(result.calls, []);
});
