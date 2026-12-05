// sdkloom recipe list | recipe add <name> — copies a ready-made middleware into the project as source the author owns.

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Io } from "../io.ts";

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

export function recipeList(io: Io): number {
  const names = recipeNames();
  const width = Math.max(...names.map((name) => name.length)) + 2;
  io.out("Recipes (add one with: sdkloom recipe add <name>):");
  names.forEach((name) => io.out(`  ${name.padEnd(width)}${summary(name)}`));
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
