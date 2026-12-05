// Runs every local check in order and stops at the first failure.
// sdkloom does not use a CI service: `npm run verify` is the single gate.

import { spawnSync } from "node:child_process";

interface Step {
  readonly name: string;
  readonly script: string;
}

const STEPS: readonly Step[] = [
  { name: "typecheck", script: "typecheck" },
  { name: "tests + coverage (80%)", script: "test:coverage" },
];

function runStep(step: Step): boolean {
  console.log(`\n▶ ${step.name}`);
  const result = spawnSync("npm", ["run", "--silent", step.script], { stdio: "inherit" });
  return result.status === 0;
}

const failed = STEPS.find((step) => !runStep(step));

if (failed === undefined) {
  console.log("\n✔ verify passed");
} else {
  console.error(`\n✖ verify failed at: ${failed.name}`);
  process.exitCode = 1;
}
