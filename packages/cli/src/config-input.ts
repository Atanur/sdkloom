// Client settings for `sdkloom record` and `sdkloom contract`: from --config, --config-file, or SDKLOOM_CONFIG. A file
// keeps credentials out of shell history and process lists; "-" reads standard input.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/** Parses an object of client settings without ever quoting the text in an error: it may hold credentials. */
export function parseConfigJson(text: string, source: string): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error(`${source} is not valid JSON`);
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(`${source} must be a JSON object`);
  return value as Record<string, unknown>;
}

/**
 * Client settings from `--config`, `--config-file` or the SDKLOOM_CONFIG environment variable. At most one source; a
 * file name of "-" reads standard input. Returns {} when none is given.
 */
export function readConfig(cwd: string, inline: string | undefined, file: string | undefined): Record<string, unknown> {
  if (inline !== undefined && file !== undefined) throw new Error("use --config or --config-file, not both");
  const source = file !== undefined ? "--config-file" : inline !== undefined ? "--config" : "SDKLOOM_CONFIG";
  if (file !== undefined) {
    let text: string;
    try {
      text = file === "-" ? readFileSync(0, "utf8") : readFileSync(resolve(cwd, file), "utf8");
    } catch {
      throw new Error(`--config-file: cannot read ${file === "-" ? "standard input" : file}`);
    }
    return parseConfigJson(text, source);
  }
  const text = inline ?? process.env["SDKLOOM_CONFIG"];
  return text === undefined || text === "" ? {} : parseConfigJson(text, source);
}
