// Runs every local check in order and stops at the first failure.
// sdkloom does not use a CI service: `npm run verify` is the single gate. It is a release gate: a runtime version that
// is missing (and cannot run in a container), a skipped test or an unsupported test fails it. The kit tests run with
// --strict, and each example's tests run under its release-gate policy, examples/<name>/sdkloom.gate.json.

import { spawnSync } from "node:child_process";

interface Step {
  readonly name: string;
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd?: string;
}

const SDKLOOM = ["packages/cli/src/main.ts"];
const EXAMPLES = ["examples/petstore", "examples/payments", "examples/openapi-shop"];

/** Dogfooding: every example must be reproducible from its lock and pass its own tests. */
const exampleSteps = (dir: string): Step[] => [
  { name: `${dir}: build --check`, command: "node", args: ["../../packages/cli/src/main.ts", "build", "--check"], cwd: dir },
  { name: `${dir}: test --gate`, command: "node", args: ["../../packages/cli/src/main.ts", "test", "--container", "--strict", "--gate", "sdkloom.gate.json"], cwd: dir },
];

const STEPS: readonly Step[] = [
  { name: "typecheck", command: "npm", args: ["run", "--silent", "typecheck"] },
  { name: "tests + coverage (80%)", command: "npm", args: ["run", "--silent", "test:coverage"] },
  { name: "kit check: kits/typescript", command: "node", args: [...SDKLOOM, "kit", "check", "kits/typescript"] },
  { name: "kit check: kits/python", command: "node", args: [...SDKLOOM, "kit", "check", "kits/python"] },
  { name: "python kit tests (every tested version)", command: "node", args: ["scripts/kit-tests.ts", "python", "--container", "--strict"] },
  { name: "kit check: kits/java", command: "node", args: [...SDKLOOM, "kit", "check", "kits/java"] },
  { name: "java kit tests (--release 11, every tested JDK)", command: "node", args: ["scripts/kit-tests.ts", "java", "--container", "--strict"] },
  { name: "kit check: kits/go", command: "node", args: [...SDKLOOM, "kit", "check", "kits/go"] },
  { name: "go kit tests (every tested Go)", command: "node", args: ["scripts/kit-tests.ts", "go", "--container", "--strict"] },
  { name: "kit check: kits/rust", command: "node", args: [...SDKLOOM, "kit", "check", "kits/rust"] },
  { name: "rust kit tests (every tested Rust)", command: "node", args: ["scripts/kit-tests.ts", "rust", "--container", "--strict"] },
  { name: "kit check: kits/csharp", command: "node", args: [...SDKLOOM, "kit", "check", "kits/csharp"] },
  { name: "csharp kit tests (every tested .NET)", command: "node", args: ["scripts/kit-tests.ts", "csharp", "--container", "--strict"] },
  { name: "kit check: examples/kits/sample", command: "node", args: [...SDKLOOM, "kit", "check", "examples/kits/sample"] },
  { name: "kit check: kits/template", command: "node", args: [...SDKLOOM, "kit", "check", "kits/template", "--allowed-sources", "examples/kits/allowed-sources.json"] },
  { name: "spec check", command: "node", args: [...SDKLOOM, "spec", "check"] },
  { name: "OpenAPI corpus (offline): every document builds or is reported unsupported", command: "node", args: ["scripts/openapi-corpus.ts", "--check"] },
  { name: "conformance check", command: "node", args: [...SDKLOOM, "conformance", "check"] },
  { name: "conformance run (every language target)", command: "node", args: [...SDKLOOM, "conformance", "run", "--container"] },
  ...EXAMPLES.flatMap(exampleSteps),
  { name: "npm packages: pack, install offline, init, build, test", command: "node", args: ["scripts/npm-smoke.ts"] },
  {
    name: "python 3.8 syntax floor (kit, harness, generated examples)",
    command: "python3",
    args: ["scripts/python-syntax-floor.py", "kits/python", "packages/cli/src/python", ...EXAMPLES.map((dir) => `${dir}/generated/python`)],
  },
];

function runStep(step: Step): boolean {
  console.log(`\n▶ ${step.name}`);
  const result = spawnSync(step.command, step.args, { stdio: "inherit", ...(step.cwd === undefined ? {} : { cwd: step.cwd }) });
  return result.status === 0;
}

const failed = STEPS.find((step) => !runStep(step));

if (failed === undefined) {
  console.log("\n✔ verify passed");
} else {
  console.error(`\n✖ verify failed at: ${failed.name}`);
  process.exitCode = 1;
}
