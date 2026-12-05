// An npm tarball from the generated TypeScript SDK. Node does not strip types inside node_modules, so the package
// ships JavaScript (types stripped with Node's own stripTypeScriptTypes) next to the TypeScript sources, which serve
// as the type declarations. Relative imports are rewritten from .ts to .js in both.

import { stripTypeScriptTypes } from "node:module";
import { tarGz } from "./archive.ts";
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

export function npmPackage(files: ReadonlyMap<string, string>, metadata: PackageMetadata): Artifact {
  const manifestText = files.get("package.json");
  if (manifestText === undefined) throw new Error("the TypeScript SDK has no package.json");
  const manifest = JSON.parse(manifestText) as Record<string, unknown> & { name: string; version: string; exports: Record<string, string> };
  const exportsField = Object.fromEntries(
    Object.entries(manifest.exports).map(([key, target]) => [key, { types: target, default: target.replace(/\.ts$/, ".js") }]),
  );
  const published = {
    ...manifest,
    exports: exportsField,
    ...(metadata.license === undefined ? {} : { license: metadata.license }),
    ...(metadata.homepage === undefined ? {} : { homepage: metadata.homepage }),
    ...(metadata.repository === undefined ? {} : { repository: { type: "git", url: metadata.repository } }),
    ...(metadata.authors === undefined || metadata.authors.length === 0 ? {} : { author: metadata.authors[0] }),
  };
  const entries = new Map<string, Uint8Array>([["package/package.json", text(`${JSON.stringify(published, null, 2)}\n`)]]);
  for (const [path, content] of files) {
    if (path === "package.json") continue;
    if (path.endsWith(".ts")) {
      const rewritten = rewriteImports(content);
      entries.set(`package/${path}`, text(rewritten));
      entries.set(`package/${path.replace(/\.ts$/, ".js")}`, text(stripTypes(rewritten)));
    } else {
      entries.set(`package/${path}`, text(content));
    }
  }
  return {
    fileName: tarballName(manifest.name, manifest.version),
    bytes: tarGz(entries),
    contents: [...entries.keys()].sort(),
    missing: missingFields(metadata, ["license", "repository"]),
    manifest: published,
  };
}
