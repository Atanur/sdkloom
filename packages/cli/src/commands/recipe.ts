// sdkloom recipe list | recipe add <name> — copies a ready-made middleware into the project as source the author owns.

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Io } from "../io.ts";
import { starter, starterNames } from "../starters.ts";

const RECIPES_DIR = join(import.meta.dirname, "..", "..", "recipes");
const TARGET_DIR = join("sdk", "recipes");

function recipeNames(): string[] {
  return readdirSync(RECIPES_DIR)
    .filter((file) => file.endsWith(".ts"))
    .map((file) => file.replace(/\.ts$/, ""))
    .sort();
}

/** The `doc` option of the recipe's middleware(), e.g. "Retries 429 and 5xx responses with exponential backoff." */
function summary(name: string): string {
  const text = readFileSync(join(RECIPES_DIR, `${name}.ts`), "utf8");
  return /doc: "([^"]+)"/.exec(text)?.[1] ?? "";
}

/** Bumped when the shape of `recipe list --json` changes incompatibly. */
export const RECIPE_LIST_SCHEMA_VERSION = 1;

/** The `recipe list --json` document: every recipe, and the starter templates with the recipes each copies. */
export function recipeCatalog(): Record<string, unknown> {
  const starters = starterNames().flatMap((name) => {
    const info = starter(name);
    return info === undefined ? [] : [{ name: info.name, summary: info.summary, recipes: info.recipes, add: `sdkloom init --template ${info.name}` }];
  });
  return {
    schemaVersion: RECIPE_LIST_SCHEMA_VERSION,
    command: "recipe list",
    recipes: recipeNames().map((name) => ({
      name,
      summary: summary(name),
      add: `sdkloom recipe add ${name}`,
      usedBy: starters.filter((entry) => entry.recipes.includes(name)).map((entry) => entry.name),
    })),
    starters,
  };
}

export function recipeList(io: Io, json = false): number {
  if (json) {
    io.out(JSON.stringify(recipeCatalog(), null, 2));
    return 0;
  }
  const names = recipeNames();
  const width = Math.max(...names.map((name) => name.length)) + 2;
  io.out("Recipes (add one with: sdkloom recipe add <name>):");
  names.forEach((name) => io.out(`  ${name.padEnd(width)}${summary(name)}`));
  io.out("Starter templates (start a project with: sdkloom init --template <name>):");
  starterNames().forEach((name) => io.out(`  ${name.padEnd(width)}${starter(name)?.summary ?? ""}`));
  return 0;
}

export function recipeAdd(name: string | undefined, io: Io): number {
  const names = recipeNames();
  if (name === undefined || !names.includes(name)) {
    io.err(`${name === undefined ? "name a recipe" : `unknown recipe ${name}`}; available: ${names.join(", ")}`);
    return 1;
  }
  const target = join(io.cwd, TARGET_DIR, `${name}.ts`);
  const display = `${TARGET_DIR.split("\\").join("/")}/${name}.ts`;
  if (existsSync(target)) {
    io.err(`${display} already exists; not overwriting it`);
    return 1;
  }
  mkdirSync(join(io.cwd, TARGET_DIR), { recursive: true });
  writeFileSync(target, readFileSync(join(RECIPES_DIR, `${name}.ts`), "utf8"));
  io.out(`added ${display}. Use it in sdk/index.ts:`);
  io.out(`  import { ${name} } from "./recipes/${name}.ts";`);
  io.out(`  … use: [${name}] …`);
  return 0;
}
