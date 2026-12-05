// Runs every local check in order and stops at the first failure.
// sdkloom does not use a CI service: `npm run verify` is the single gate.

import { spawnSync } from "node:child_process";

interface Step {
  readonly name: string;
  readonly command: string;
  readonly args: readonly string[];
}

const SDKLOOM = ["packages/cli/src/main.ts"];

const STEPS: readonly Step[] = [
  { name: "typecheck", command: "npm", args: ["run", "--silent", "typecheck"] },
  { name: "tests + coverage (80%)", command: "npm", args: ["run", "--silent", "test:coverage"] },
  { name: "kit check: examples/kits/sample", command: "node", args: [...SDKLOOM, "kit", "check", "examples/kits/sample"] },
  { name: "spec check", command: "node", args: [...SDKLOOM, "spec", "check"] },
  { name: "conformance check", command: "node", args: [...SDKLOOM, "conformance", "check"] },
];

function runStep(step: Step): boolean {
  console.log(`\n▶ ${step.name}`);
  const result = spawnSync(step.command, step.args, { stdio: "inherit" });
  return result.status === 0;
}

const failed = STEPS.find((step) => !runStep(step));

if (failed === undefined) {
  console.log("\n✔ verify passed");
} else {
  console.error(`\n✖ verify failed at: ${failed.name}`);
  process.exitCode = 1;
}
