// The published packages work: pack them, install both tarballs into an empty project with npm (offline: nothing
// comes from the registry), and run `sdkloom init`, `build` and `test` through the installed bin.

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pack } from "./pack-npm.ts";

const root = mkdtempSync(join(tmpdir(), "sdkloom-npm-"));
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key !== "NODE_TEST_CONTEXT"));

function step(command: string, args: readonly string[]): void {
  const result = spawnSync(command, args, { cwd: join(root, "project"), encoding: "utf8", env });
  if (result.status !== 0) throw new Error(`${command} ${args.join(" ")} failed:\n${result.stdout}${result.stderr}`);
  if (/ [1-9]\d* failed/.test(result.stdout)) throw new Error(`${args.join(" ")} reported failures:\n${result.stdout}`);
}

try {
  const [core, cli] = pack(join(root, "packages"));
  mkdirSync(join(root, "project"), { recursive: true });
  writeFileSync(join(root, "project", "package.json"), '{ "name": "smoke", "private": true, "type": "module" }\n');
  step("npm", ["install", "--offline", "--no-audit", "--no-fund", "--save-dev", core ?? "", cli ?? ""]);
  const bin = join(root, "project", "node_modules", ".bin", "sdkloom");
  step(bin, ["init"]);
  step(bin, ["build"]);
  step(bin, ["test"]);
  console.log("npm packages: installed, init, build and test passed");
} finally {
  rmSync(root, { recursive: true, force: true });
}
