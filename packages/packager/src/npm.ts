// An npm tarball from the generated TypeScript SDK. Node does not strip types inside node_modules, so the package
// ships JavaScript (types stripped with Node's own stripTypeScriptTypes) as ES modules and as CommonJS, each with
// type declarations written by ./dts.ts, and no TypeScript sources: `skipLibCheck` does not skip a .ts file in
// node_modules, so a package that exposed one would break its users' builds.

import { stripTypeScriptTypes } from "node:module";
import { tarGz } from "./archive.ts";
import { toCommonJs } from "./cjs.ts";
import { declarations } from "./dts.ts";
import { missingFields, text, type Artifact, type PackageMetadata } from "./metadata.ts";

function stripTypes(source: string): string {
  const original = process.emitWarning;
  process.emitWarning = () => undefined;
  try {
    return stripTypeScriptTypes(source, { mode: "strip" });
  } finally {
    process.emitWarning = original;
  }
}

/** from "./runtime/http.ts" → from "./runtime/http.js" (relative specifiers only). */
export function rewriteImports(source: string): string {
  return source.replace(/((?:from|import)\s*\(?\s*["'])(\.{1,2}\/[^"']+)\.ts(["'])/g, "$1$2.js$3");
}

/** The TypeScript SDK as plain JavaScript: every .ts file stripped of types with its imports pointing at .js. */
export function toJavaScript(files: ReadonlyMap<string, string>): Map<string, string> {
  const result = new Map<string, string>();
  for (const [path, content] of files) {
    if (path.endsWith(".ts")) result.set(path.replace(/\.ts$/, ".js"), stripTypes(rewriteImports(content)));
  }
  return result;
}

/** "@acme/payments" → "acme-payments-1.2.0.tgz", the name npm pack gives. */
export function tarballName(name: string, version: string): string {
  return `${name.replace(/^@/, "").replace("/", "-")}-${version}.tgz`;
}

/** "./src/testing.ts" → "testing" (the path under src/ without its extension). */
function entryOf(target: string): string {
  const match = /^\.\/src\/(.+)\.ts$/.exec(target);
  if (match?.[1] === undefined) throw new Error(`package.json exports "${target}", which is not a TypeScript file under ./src/`);
  return match[1];
}

/** The conditions under which a package entry is found: ES modules and CommonJS, each with its own declarations. */
function exportConditions(entry: string): Record<string, unknown> {
  return {
    import: { types: `./dist/esm/${entry}.d.ts`, default: `./dist/esm/${entry}.js` },
    require: { types: `./dist/cjs/${entry}.d.cts`, default: `./dist/cjs/${entry}.cjs` },
  };
}

/**
 * The npm tarball of the SDK. Consumers never see TypeScript sources: dist/esm holds the JavaScript (types stripped)
 * with .d.ts declarations, dist/cjs the same as CommonJS with .d.cts declarations, and `exports` picks one by how the
 * package is imported (`import` or `require`) and by where its types are read.
 */
export function npmPackage(files: ReadonlyMap<string, string>, metadata: PackageMetadata): Artifact {
  const manifestText = files.get("package.json");
  if (manifestText === undefined) throw new Error("the TypeScript SDK has no package.json");
  const manifest = JSON.parse(manifestText) as Record<string, unknown> & { name: string; version: string; exports: Record<string, string> };
  const entries = Object.fromEntries(Object.entries(manifest.exports).map(([key, target]) => [key, entryOf(target)]));
  const index = entries["."];
  const published = {
    ...manifest,
    ...(index === undefined ? {} : { main: `./dist/cjs/${index}.cjs`, module: `./dist/esm/${index}.js`, types: `./dist/esm/${index}.d.ts` }),
    exports: Object.fromEntries(Object.entries(entries).map(([key, entry]) => [key, exportConditions(entry)])),
    // Older TypeScript module resolution ("node") ignores `exports`; it finds subpaths here.
    typesVersions: { "*": Object.fromEntries(Object.entries(entries).filter(([key]) => key !== ".").map(([key, entry]) => [key.replace(/^\.\//, ""), [`dist/esm/${entry}.d.ts`]])) },
    files: ["dist", "README.md"],
    ...(metadata.license === undefined ? {} : { license: metadata.license }),
    ...(metadata.homepage === undefined ? {} : { homepage: metadata.homepage }),
    ...(metadata.repository === undefined ? {} : { repository: { type: "git", url: metadata.repository } }),
    ...(metadata.authors === undefined || metadata.authors.length === 0 ? {} : { author: metadata.authors[0] }),
  };
  const entriesOut = new Map<string, Uint8Array>([["package/package.json", text(`${JSON.stringify(published, null, 2)}\n`)]]);
  for (const [path, content] of files) {
    if (path === "package.json") continue;
    const source = /^src\/(.+)\.ts$/.exec(path)?.[1];
    if (source === undefined) {
      entriesOut.set(`package/${path}`, text(content));
      continue;
    }
    const rewritten = rewriteImports(content);
    const javaScript = stripTypes(rewritten);
    entriesOut.set(`package/dist/esm/${source}.js`, text(javaScript));
    entriesOut.set(`package/dist/esm/${source}.d.ts`, text(declarations(content, path, ".js")));
    entriesOut.set(`package/dist/cjs/${source}.cjs`, text(toCommonJs(javaScript, path)));
    entriesOut.set(`package/dist/cjs/${source}.d.cts`, text(declarations(content, path, ".cjs")));
  }
  return {
    fileName: tarballName(manifest.name, manifest.version),
    bytes: tarGz(entriesOut),
    contents: [...entriesOut.keys()].sort(),
    missing: missingFields(metadata, ["license", "repository"]),
    manifest: published,
  };
}
