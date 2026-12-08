// The declaration and CommonJS emitters run on every `sdkloom publish`: each IR shape the generators can produce must be readable by them.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extract } from "@sdkloom/core";
import { generateTypeScript } from "../../gen-typescript/src/index.ts";
import { edgeIr } from "../../gen-typescript/test/edge-fixture.ts";
import { bareDefinition, readmeDefinition } from "../../gen-typescript/test/readme-fixture.ts";
import { secretIr } from "../../gen-typescript/test/secret-fixture.ts";
import { definition, loadKit } from "../../gen-typescript/test/fixture.ts";
import { npmPackage } from "../src/index.ts";

const root = mkdtempSync(join(tmpdir(), "sdkloom-breadth-"));
after(() => rmSync(root, { recursive: true, force: true }));

const REPOSITORY = join(import.meta.dirname, "..", "..", "..");
const TSC = join(REPOSITORY, "node_modules", ".bin", "tsc");

const FIXTURES = [
  ["payments", () => extract(definition)],
  ["edge", () => ({ ir: edgeIr(), middlewareSources: new Map<string, string>() })],
  ["secrets", () => secretIr()],
  ["shop", () => extract(readmeDefinition)],
  ["bare", () => extract(bareDefinition)],
] as const;

for (const [name, make] of FIXTURES) {
  test(`the ${name} SDK gets declarations and a CommonJS build that load and type-check`, { skip: !existsSync(TSC) }, () => {
    const { ir, middlewareSources } = make();
    const files = generateTypeScript({ ir, middlewareSources, kit: loadKit(), packageName: `@acme/${name}`, version: "1.0.0", sdkloomVersion: "0.1.0", source: "sdk/index.ts" }).files;
    const artifact = npmPackage(files, { license: "MIT", repository: "https://github.com/acme/sdk" });
    const dir = join(root, name);
    const target = join(dir, "node_modules", "@acme", name);
    mkdirSync(target, { recursive: true });
    writeFileSync(join(dir, "pkg.tgz"), artifact.bytes);
    assert.equal(spawnSync("tar", ["-xzf", join(dir, "pkg.tgz"), "-C", target, "--strip-components=1"], { encoding: "utf8" }).status, 0);

    // CommonJS: every module loads, which also proves no import is left behind.
    const modules = artifact.contents.filter((path) => path.endsWith(".cjs")).map((path) => path.replace("package/", ""));
    const load = spawnSync(process.execPath, ["-e", `for (const file of ${JSON.stringify(modules)}) require(${JSON.stringify(target)} + "/" + file);`], { encoding: "utf8" });
    assert.equal(load.status, 0, load.stderr);

    // Declarations: every file of both formats type-checks with skipLibCheck off.
    writeFileSync(join(dir, "types.d.ts"), readFileSync(join(REPOSITORY, "types", "node.d.ts"), "utf8"));
    for (const [format, extension] of [["esm", ".d.ts"], ["cjs", ".d.cts"]] as const) {
      const declarations = artifact.contents.filter((path) => path.startsWith(`package/dist/${format}/`) && path.endsWith(extension)).map((path) => join(target, path.replace("package/", "")));
      writeFileSync(join(dir, `tsconfig.${format}.json`), JSON.stringify({ compilerOptions: { strict: true, noEmit: true, skipLibCheck: false, module: "nodenext", moduleResolution: "nodenext", target: "es2022", lib: ["es2022"], types: [] }, files: [join(dir, "types.d.ts"), ...declarations] }));
      const result = spawnSync(TSC, ["-p", join(dir, `tsconfig.${format}.json`)], { cwd: dir, encoding: "utf8" });
      assert.equal(result.status, 0, `${name} ${format}:\n${result.stdout}${result.stderr}`);
    }
  });
}
