// Module resolution for the sdkloom command, registered before anything else loads (main.ts imports it first, and the
// processes that run an author's TypeScript tests get it with --import):
//
// - An SDK project outside this repository may import @sdkloom/core without installing it: when the project's own
//   node_modules has no copy, the one next to this command is used.
// - In the published npm package the sources are JavaScript (Node does not strip types inside node_modules) but keep
//   their imports as written: "./run.ts" and "@sdkloom/ir". Inside the package those resolve to the .js files in the
//   repository's layout. Specifiers are mapped here instead of being rewritten in the text, so code that writes
//   TypeScript for SDK authors (templates, generators) is shipped exactly as it is.

import { registerHooks } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const CORE = "@sdkloom/core";
/** The package (or repository) root: this file is packages/cli/src/resolve-core.{ts,js}. */
const ROOT = pathToFileURL(`${join(import.meta.dirname, "..", "..", "..")}/`).href;
const PUBLISHED = import.meta.url.endsWith(".js");

/** The specifier to resolve instead, for an import made by a file of the published package; undefined to keep it. */
export function publishedSpecifier(specifier: string, parentURL: string | undefined, root: string = ROOT): string | undefined {
  if (parentURL === undefined || !parentURL.startsWith(root) || /(^|\/)node_modules\//.test(parentURL.slice(root.length))) return undefined;
  if (/^\.{1,2}\//.test(specifier) && specifier.endsWith(".ts")) return `${specifier.slice(0, -3)}.js`;
  const name = /^@sdkloom\/([a-z-]+)$/.exec(specifier)?.[1];
  return name !== undefined && name !== "core" ? `${root}packages/${name}/src/index.js` : undefined;
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    const mapped = PUBLISHED ? publishedSpecifier(specifier, context.parentURL) : undefined;
    if (mapped !== undefined) return nextResolve(mapped, context);
    try {
      return nextResolve(specifier, context);
    } catch (error: unknown) {
      if (specifier !== CORE && !specifier.startsWith(`${CORE}/`)) throw error;
      return nextResolve(specifier, { ...context, parentURL: import.meta.url });
    }
  },
});
