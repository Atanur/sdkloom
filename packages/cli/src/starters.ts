// Starter templates for `sdkloom init --template <name>`: an ordinary definition for a common API shape (packages/cli/starters)
// and the recipes it uses (its `// @recipes a, b` line), copied into the project as source the author owns and edits.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const STARTERS_DIR = join(import.meta.dirname, "..", "starters");
const RECIPES_DIR = join(import.meta.dirname, "..", "recipes");

export interface Starter {
  readonly name: string;
  /** The first line of the file's header, after "Starter: <name> — ". */
  readonly summary: string;
  /** Recipes the definition imports from ./recipes, in the order its `@recipes` line names them. */
  readonly recipes: readonly string[];
}

export function starterNames(): readonly string[] {
  return readdirSync(STARTERS_DIR)
    .filter((file) => file.endsWith(".ts"))
    .map((file) => file.replace(/\.ts$/, ""))
    .sort();
}

function source(name: string): string {
  return readFileSync(join(STARTERS_DIR, `${name}.ts`), "utf8");
}

export function starter(name: string): Starter | undefined {
  if (!starterNames().includes(name)) return undefined;
  const text = source(name);
  const summary = /^\/\/ Starter: [\w-]+ — (.+)$/m.exec(text)?.[1] ?? "";
  const recipes = (/^\/\/ @recipes (.+)$/m.exec(text)?.[1] ?? "")
    .split(",")
    .map((recipe) => recipe.trim())
    .filter((recipe) => recipe !== "");
  return { name, summary, recipes };
}

/** The files a starter adds to a project: its definition as sdk/index.ts and every recipe it uses under sdk/recipes. */
export function starterFiles(name: string): readonly (readonly [string, string])[] {
  const info = starter(name);
  if (info === undefined) return [];
  return [["sdk/index.ts", source(name)], ...info.recipes.map((recipe) => [`sdk/recipes/${recipe}.ts`, readFileSync(join(RECIPES_DIR, `${recipe}.ts`), "utf8")] as const)];
}
