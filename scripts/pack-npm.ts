// Builds the two npm packages that make sdkloom installable with npm, npx, pnpm, yarn and bun:
//
//   @sdkloom/core  the API SDK definitions import (sdk, t, model, middleware, logic…), with @sdkloom/ir inside it
//   sdkloom        the `sdkloom` command: every other package, the kits, recipes and test harnesses
//
// Node does not strip types inside node_modules, so .ts sources become .js (types stripped with Node's own
// stripTypeScriptTypes, imports rewritten). @sdkloom/core also ships its .ts sources as its type declarations.
// The repository layout is kept inside the sdkloom package, so paths computed from import.meta.dirname still work.
//
//   node scripts/pack-npm.ts [--out dist-npm]     write sdkloom-<version>.tgz and sdkloom-core-<version>.tgz, and SHA256SUMS.txt
//                                                 beside them (`sha256sum -c SHA256SUMS.txt` checks the files; same inputs, same bytes)

import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { dirname, join, posix, relative } from "node:path";
import { rewriteImports, tarGz } from "../packages/packager/src/index.ts";
import { SDKLOOM_VERSION } from "../packages/cli/src/kits.ts";

const ROOT = join(import.meta.dirname, "..");
const REPOSITORY = "https://github.com/Atanur/sdkloom";
const HOMEPAGE = "https://sdkloom.atanur.dev";
const KEYWORDS = ["sdk", "sdk-generator", "api-client", "openapi", "openapi-generator", "code-generation", "typescript", "python", "java", "go", "rust", "csharp"];

type Files = Map<string, Uint8Array>;

const encoder = new TextEncoder();
const text = (value: string): Uint8Array => encoder.encode(value);

function stripTypes(source: string): string {
  const original = process.emitWarning;
  process.emitWarning = () => undefined;
  try {
    return stripTypeScriptTypes(source, { mode: "strip" });
  } finally {
    process.emitWarning = original;
  }
}

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

/** `@sdkloom/<name>` → a relative path to that package's entry, as seen from `from` (both package-relative). */
export function rewritePackageImports(source: string, from: string, target: (name: string) => string | undefined): string {
  return source.replace(/((?:from|import)\s*\(?\s*["'])@sdkloom\/([a-z-]+)(["'])/g, (whole, head: string, name: string, tail: string) => {
    const entry = target(name);
    if (entry === undefined) return whole;
    const path = posix.relative(posix.dirname(from), entry);
    return `${head}${path.startsWith(".") ? path : `./${path}`}${tail}`;
  });
}

function manifest(fields: Record<string, unknown>): Uint8Array {
  return text(
    `${JSON.stringify(
      {
        ...fields,
        version: SDKLOOM_VERSION,
        type: "module",
        license: "Apache-2.0",
        homepage: HOMEPAGE,
        repository: { type: "git", url: `git+${REPOSITORY}.git` },
        bugs: `${REPOSITORY}/issues`,
        keywords: KEYWORDS,
        engines: { node: ">=24" },
      },
      null,
      2,
    )}\n`,
  );
}

/** @sdkloom/core: src/ and ir/ as .ts (types) and .js. */
function corePackage(): Files {
  const files: Files = new Map();
  const entries = { core: "src/index.js", ir: "ir/index.js" } as const;
  for (const [name, prefix] of [["core", "src"], ["ir", "ir"]] as const) {
    const source = join(ROOT, "packages", name, "src");
    for (const path of walk(source).filter((file) => file.endsWith(".ts"))) {
      const at = posix.join(prefix, relative(source, path).split("\\").join("/"));
      const rewritten = rewritePackageImports(rewriteImports(readFileSync(path, "utf8")), at, (target) => (target === "ir" ? entries.ir : undefined));
      files.set(`package/${at}`, text(rewritten));
      files.set(`package/${at.replace(/\.ts$/, ".js")}`, text(stripTypes(rewritten)));
    }
  }
  files.set(
    "package/package.json",
    manifest({
      name: "@sdkloom/core",
      description: "Define an API SDK once in TypeScript (operations, models, auth, middleware, logic); sdkloom generates it in TypeScript, Python, Java, Go, Rust and C#.",
      exports: { ".": { types: "./src/index.ts", default: "./src/index.js" } },
      files: ["src", "ir", "README.md", "LICENSE"],
    }),
  );
  files.set(
    "package/README.md",
    text(`# @sdkloom/core\n\nThe definition API of [sdkloom](${HOMEPAGE}): describe an HTTP API, its auth and client logic once in TypeScript, and sdkloom generates zero-dependency SDKs for TypeScript, Python, Java, Go, Rust and C#.\n\n\`\`\`sh\nnpm install -D sdkloom @sdkloom/core\nnpx sdkloom init\n\`\`\`\n\nSee ${REPOSITORY}.\n`),
  );
  files.set("package/LICENSE", readFileSync(join(ROOT, "LICENSE")));
  return files;
}

/**
 * sdkloom: every package but core as .js, plus kits, recipes and harnesses, in the repository's layout. The sources keep
 * their imports as written ("./run.ts", "@sdkloom/ir"); the command's resolve hook (packages/cli/src/resolve-core.ts)
 * maps them inside the package. Only main.js, which loads before the hook, has its two imports rewritten.
 */
function cliPackage(): Files {
  const files: Files = new Map();
  const names = readdirSync(join(ROOT, "packages")).filter((name) => name !== "core");
  for (const name of names) {
    const source = join(ROOT, "packages", name, "src");
    for (const path of walk(source)) {
      const at = relative(ROOT, path).split("\\").join("/");
      if (!path.endsWith(".ts")) {
        files.set(`package/${at}`, readFileSync(path));
        continue;
      }
      const js = stripTypes(readFileSync(path, "utf8"));
      files.set(`package/${at.replace(/\.ts$/, ".js")}`, text(at === "packages/cli/src/main.ts" ? rewriteImports(js) : js));
    }
  }
  // Recipes and starters are copied into the author's project as TypeScript, adapters as Rust; kits are read as text.
  for (const dir of ["packages/cli/recipes", "packages/cli/starters", "packages/cli/adapters", "kits"]) {
    for (const path of walk(join(ROOT, dir))) {
      const at = relative(ROOT, path).split("\\").join("/");
      // The template for new language kits and its guide are for contributors, not for the command.
      if (/(__pycache__|\/target\/|\/bin\/|\/obj\/|\.class$|\.pyc$)/.test(at) || at.startsWith("kits/template/") || at === "kits/README.md") continue;
      files.set(`package/${at}`, readFileSync(path));
    }
  }
  files.set(
    "package/package.json",
    manifest({
      name: "sdkloom",
      description: "Write your API SDK once in TypeScript: zero-dependency SDKs for TypeScript, Python, Java, Go, Rust and C#, tested to behave the same. OpenAPI import, breaking-change detection per language, packaging for every registry.",
      bin: { sdkloom: "packages/cli/src/main.js" },
      exports: { ".": "./packages/cli/src/run.js" },
      dependencies: { "@sdkloom/core": SDKLOOM_VERSION },
    }),
  );
  files.set("package/README.md", readFileSync(join(ROOT, "README.md")));
  files.set("package/LICENSE", readFileSync(join(ROOT, "LICENSE")));
  return files;
}

export const CHECKSUMS_FILE = "SHA256SUMS.txt";

/** The text of SHA256SUMS.txt, in the format of `sha256sum`: "<hex>  <file name>", sorted by name, one LF-ended line each. */
export function checksums(files: ReadonlyMap<string, Uint8Array>): string {
  return [...files.entries()]
    .sort(([a], [b]) => (a === b ? 0 : a < b ? -1 : 1))
    .map(([name, bytes]) => `${createHash("sha256").update(bytes).digest("hex")}  ${name}\n`)
    .join("");
}

/** Writes the two packages and SHA256SUMS.txt into `out`; returns the two package paths (core first, then sdkloom). */
export function pack(out: string): readonly string[] {
  mkdirSync(out, { recursive: true });
  const written: string[] = [];
  const packed = new Map<string, Uint8Array>();
  for (const [fileName, files] of [[`sdkloom-core-${SDKLOOM_VERSION}.tgz`, corePackage()], [`sdkloom-${SDKLOOM_VERSION}.tgz`, cliPackage()]] as const) {
    const path = join(out, fileName);
    const bytes = tarGz(files);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, bytes);
    packed.set(fileName, bytes);
    written.push(path);
  }
  writeFileSync(join(out, CHECKSUMS_FILE), checksums(packed));
  return written;
}

if (import.meta.main) {
  const at = process.argv.indexOf("--out");
  const out = at >= 0 && process.argv[at + 1] !== undefined ? process.argv[at + 1] ?? "" : join(ROOT, "dist-npm");
  for (const path of [...pack(out), join(out, CHECKSUMS_FILE)]) console.log(`wrote ${relative(process.cwd(), path)}`);
}
