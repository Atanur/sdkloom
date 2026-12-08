// sdkloom compare <language> <path> [--strict] — the public methods of an existing SDK against the generated one.
//
// The generated side is the in-memory build of the language's target, read with the same heuristic extractor as the old
// SDK (not api.json plus naming rules): api.json lists operations only, while users also call helpers, builders,
// pagination and model methods, and one extractor on both sides applies the same blind spots to both, so a difference
// is a difference in the code, not in two different readings of it. Nothing is written to disk.

import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { buildInMemory } from "../build.ts";
import { plural, type Io } from "../io.ts";
import type { Language } from "../kits.ts";
import { loadProject } from "../project.ts";
import { compareSurfaces, type Comparison, type Entry } from "../surface/compare.ts";
import { extractSurface } from "../surface/extract.ts";
import { apiFilesOf, readSources } from "../surface/files.ts";
import { messageOf } from "./build.ts";

const LANGUAGES: readonly Language[] = ["typescript", "python", "java", "go", "rust", "csharp"];
const EXIT_USAGE = 2;

const isLanguage = (name: string): name is Language => (LANGUAGES as readonly string[]).includes(name);

const counts = (entry: Entry): string => [...entry.params].sort((a, b) => a - b).join("/");
const describe = (entry: Entry): string => `${entry.owner === "" ? "" : `${entry.owner}.`}${entry.name}(${plural(Math.min(...entry.params), "param")}${entry.params.size > 1 ? ", overloaded" : ""})`;

function report(result: Comparison, language: Language, oldPath: string, outDir: string, io: Io): number {
  io.out(`compare ${language}: old SDK ${oldPath} (${plural(result.oldCount, "public method")}) vs generated ${outDir} (${plural(result.newCount, "public method")})`);
  io.out(`matched: ${result.matched}`);
  io.out(`only in the old SDK (would break users): ${result.missing.length}`);
  result.missing.forEach((entry) => io.out(`  ${describe(entry)}  ${entry.file}`));
  io.out(`possible renames (old -> new): ${result.renamed.length}`);
  result.renamed.forEach((pair) => io.out(`  ${describe(pair.old)} -> ${describe(pair.new)}  (similarity ${pair.score.toFixed(2)})`));
  io.out(`only in the new SDK: ${result.added.length}`);
  result.added.forEach((entry) => io.out(`  ${describe(entry)}`));
  io.out(`parameter count differs: ${result.paramDiffs.length}`);
  result.paramDiffs.forEach((pair) => io.out(`  ${pair.old.owner === "" ? "" : `${pair.old.owner}.`}${pair.old.name}: old ${counts(pair.old)}, new ${counts(pair.new)}`));

  const broken = result.missing.length + result.renamed.length;
  io.out(broken === 0 ? "no methods of the old SDK are missing" : `${plural(broken, "method")} of the old SDK ${broken === 1 ? "is" : "are"} missing or renamed (renames count as missing for --strict)`);
  return broken;
}

export async function compareCommand(language: string | undefined, path: string | undefined, strict: boolean, io: Io): Promise<number> {
  if (language === undefined || path === undefined) {
    io.err("usage: sdkloom compare <language> <path-to-old-sdk> [--strict]");
    return EXIT_USAGE;
  }
  if (!isLanguage(language)) {
    io.err(`unknown language "${language}"; use one of: ${LANGUAGES.join(", ")}`);
    return EXIT_USAGE;
  }
  const oldRoot = resolve(io.cwd, path);
  if (!existsSync(oldRoot)) {
    io.err(`${path}: no such file or directory`);
    return 1;
  }
  try {
    const project = await loadProject(io.cwd, io.config);
    const target = buildInMemory(project).targets.find((candidate) => candidate.name === language);
    if (target === undefined) {
      io.err(`no ${language} target in sdkloom.config.ts; add targets.${language} to compare against it`);
      return 1;
    }
    const oldMethods = extractSurface(language, readSources(oldRoot, language));
    if (oldMethods.length === 0) {
      io.err(`no public methods found in ${path} as ${language}; is the path and the language right?`);
      return 1;
    }
    const newMethods = extractSurface(language, apiFilesOf(target.files, language));
    const broken = report(compareSurfaces(oldMethods, newMethods), language, path, `${target.outDir}/`, io);
    return strict && broken > 0 ? 1 : 0;
  } catch (error: unknown) {
    io.err(messageOf(error));
    return 1;
  }
}
