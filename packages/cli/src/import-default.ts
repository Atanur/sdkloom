// Imports of the files an SDK author writes (sdkloom.config.ts, sdk/index.ts, sdkloom.workspace.ts).

import { pathToFileURL } from "node:url";

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

let loads = 0;

/** Imports a module's default export, bypassing the module cache so edits are picked up. */
export async function importDefault(path: string): Promise<unknown> {
  loads += 1;
  const module = (await import(`${pathToFileURL(path).href}?load=${loads}`)) as { readonly default?: unknown };
  return module.default;
}
