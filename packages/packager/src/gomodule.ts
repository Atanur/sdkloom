// A Go module zip in the layout the module proxy serves (https://go.dev/ref/mod#zip-files): every file under
// "<module>@v<version>/". Go modules are published by tagging the repository; this zip is what the proxy will serve.

import { zip } from "./archive.ts";
import { text, type Artifact } from "./metadata.ts";

export function goModule(files: ReadonlyMap<string, string>, module: string, version: string): Artifact {
  const prefix = `${module}@v${version}/`;
  const entries = new Map([...files].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([path, content]): [string, Uint8Array] => [`${prefix}${path}`, text(content)]));
  return { fileName: `v${version}.zip`, bytes: zip(entries), contents: [...entries.keys()], missing: [] };
}
