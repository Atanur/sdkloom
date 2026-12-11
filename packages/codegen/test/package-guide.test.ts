import { test } from "node:test";
import assert from "node:assert/strict";
import { createFileTree } from "../src/file-tree.ts";
import { createLock, verifyLock, withLockedFiles } from "../src/lock.ts";
import { agentsMarkdown, llmsText, type PackageGuide } from "../src/package-guide.ts";

const guide = (extra: Partial<PackageGuide> = {}): PackageGuide => ({
  title: "payments",
  summary: "Payments API.\nCharges and refunds.",
  language: "python",
  packageName: "acme-payments",
  version: "1.2.0",
  install: "pip install acme-payments==1.2.0",
  importLine: "from acme_payments import PaymentsClient",
  kind: "api",
  operations: [{ name: "create_charge", detail: "POST /charges", doc: "Creates a charge." }, { name: "old_refund", detail: "POST /refunds", deprecated: "Use create_refund." }],
  logic: [],
  models: [{ name: "Charge", doc: "A charge." }],
  errors: [{ name: "NotFound" }],
  environment: ["PAYMENTS_API_KEY"],
  ...extra,
});

test("AGENTS.md has install, first call guidance, the API summary and rules", () => {
  const text = agentsMarkdown(guide());
  assert.match(text, /^# payments \(python\) — notes for coding agents\n/);
  assert.match(text, /## Install\n\n```sh\npip install acme-payments==1\.2\.0\n```/);
  assert.match(text, /## First call\n\n```\nfrom acme_payments import PaymentsClient\n```/);
  assert.match(text, /`PAYMENTS_API_KEY`/);
  assert.match(text, /- `create_charge` — `POST \/charges`: Creates a charge\./);
  assert.match(text, /- `old_refund` — `POST \/refunds` \(deprecated: Use create_refund\.\)/);
  assert.match(text, /## Errors\n\n- `NotFound`/);
  assert.doesNotMatch(text, /## Logic functions/);
  assert.match(text, /Payments API\. Charges and refunds\./);
  assert.ok(text.endsWith("\n"));
});

test("a logic-only package says it makes no HTTP calls and lists its functions", () => {
  const text = agentsMarkdown(guide({ kind: "logic-only", operations: [], errors: [], environment: [], logic: [{ name: "fee_cents", detail: "(amount: int) -> int" }] }));
  assert.match(text, /a logic package: pure functions and models, no HTTP calls/);
  assert.match(text, /## Logic functions\n\n- `fee_cents` — `\(amount: int\) -> int`/);
  assert.doesNotMatch(text, /## Operations/);
  assert.doesNotMatch(text, /environment/);
});

test("llms.txt is a title, a summary quote and links", () => {
  const text = llmsText(guide());
  assert.equal(text.split("\n")[0], "# payments");
  assert.match(text, /\n> Payments API\. Charges and refunds\.\n/);
  assert.match(text, /Public API: 2 operations, 1 models, 1 errors\./);
  assert.match(text, /- \[AGENTS\.md\]\(AGENTS\.md\)/);
  assert.match(llmsText({ ...guide(), summary: "" }), /> payments SDK for python/);
});

test("rendering is deterministic", () => {
  assert.equal(agentsMarkdown(guide()), agentsMarkdown(guide()));
  assert.equal(llmsText(guide()), llmsText(guide()));
});

test("withLockedFiles records extra files so a later check accepts them", () => {
  const files = createFileTree([["b.txt", "b\n"]]);
  const lock = createLock({ sdkloom: "0", profile: "x", ir: {}, kits: [], blocks: [], files, trace: new Map() });
  const extra = createFileTree([["AGENTS.md", "guide\n"], ["c.txt", "c\n"]]);
  const extended = withLockedFiles(lock, extra, ["ir:docs"]);
  assert.deepEqual(extended.files.map((file) => file.path), ["AGENTS.md", "b.txt", "c.txt"]);
  assert.deepEqual(extended.files[0]?.from, ["ir:docs"]);
  assert.ok(extended.output.sha256 !== lock.output.sha256);
  assert.deepEqual(verifyLock(extended, createFileTree([...files, ...extra])), []);
  assert.deepEqual(verifyLock(lock, files), [], "the original lock is unchanged");
  const replaced = withLockedFiles(extended, createFileTree([["c.txt", "changed\n"]]), []);
  assert.equal(replaced.files.length, 3);
});
