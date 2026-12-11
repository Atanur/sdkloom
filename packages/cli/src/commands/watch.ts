// sdkloom watch [--test] [--json] [--debounce <ms>]: rebuilds (or rebuilds and tests) the project every time one of its
// files changes. Changes that arrive together are debounced into one run; a change during a run queues exactly one more.
// Each run is a fresh `sdkloom build` or `sdkloom test` in a child process, so edits to any module the definition imports
// (sdk/recipes/*.ts, shared models) are seen, not only sdk/index.ts. Output directories are never watched, so a build does
// not trigger itself. It runs until it is stopped (Ctrl-C, or the signal a caller passes).

import { spawn } from "node:child_process";
import { existsSync, watch as fsWatch } from "node:fs";
import { join } from "node:path";
import { buildInMemory } from "../build.ts";
import { toPosix, type Io } from "../io.ts";
import { loadProject } from "../project.ts";

export const DEFAULT_DEBOUNCE_MS = 200;
const MAX_TRIGGER_FILES = 5;
/** Bumped when the shape of a --json event changes incompatibly. */
export const WATCH_SCHEMA_VERSION = 1;

/** Directories and files a change in which never starts a run: output, dependencies, version control, editor scratch files. */
const IGNORED_DIRECTORIES: readonly string[] = ["generated", "dist", "node_modules", ".git", ".tmp", "coverage"];
const IGNORED_FILE = /(^|\/)(\.#[^/]*|[^/]*~|[^/]*\.sw[a-z]|4913|\.DS_Store)$/;

export interface CycleResult {
  readonly code: number;
  readonly out: readonly string[];
  readonly err: readonly string[];
}

/** Runs one `sdkloom <args>` in `cwd`. */
export type CycleRunner = (args: readonly string[], cwd: string) => Promise<CycleResult>;

/** Calls `onChange` with each changed path (relative to `dir`) until the returned function is called. */
export type Watcher = (dir: string, onChange: (path: string) => void) => () => void;

export interface WatchOptions {
  /** Also run scenarios and tests after each build. */
  readonly test: boolean;
  /** One JSON event per line instead of text. */
  readonly json: boolean;
  readonly debounceMs: number;
  /** Stops watching; the command then returns. Defaults to io.signal; without either it runs until the process ends. */
  readonly signal?: AbortSignal;
  readonly runner?: CycleRunner;
  readonly watcher?: Watcher;
}

/** One line of `sdkloom watch --json`. */
export type WatchEvent =
  | { readonly schemaVersion: typeof WATCH_SCHEMA_VERSION; readonly event: "start"; readonly command: string; readonly debounceMs: number }
  | { readonly schemaVersion: typeof WATCH_SCHEMA_VERSION; readonly event: "run"; readonly run: number; readonly command: string; readonly trigger: readonly string[]; readonly ok: boolean; readonly code: number; readonly output: readonly string[] }
  | { readonly schemaVersion: typeof WATCH_SCHEMA_VERSION; readonly event: "stop"; readonly runs: number; readonly ok: boolean };

/** True when a change to `path` (relative to the project, "/"-separated) should start a run. */
export function isWatched(path: string, outDirs: readonly string[] = []): boolean {
  const posix = toPosix(path);
  if (posix === "" || IGNORED_FILE.test(posix)) return false;
  const top = posix.split("/")[0] ?? "";
  if (IGNORED_DIRECTORIES.includes(top)) return false;
  return !outDirs.some((dir) => dir !== "" && (posix === dir || posix.startsWith(`${dir}/`)));
}

/** A function that calls `fn` once, `ms` after the last of a burst of calls, with every argument of the burst. */
export function debounce<T>(ms: number, fn: (items: readonly T[]) => void): { readonly push: (item: T) => void; readonly cancel: () => void } {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending: T[] = [];
  return {
    push: (item) => {
      pending = [...pending, item];
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(() => {
        const items = pending;
        pending = [];
        timer = undefined;
        fn(items);
      }, ms);
    },
    cancel: () => {
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
      pending = [];
    },
  };
}

/** The sdkloom entry point: main.ts in the repository, main.js in the npm package. */
function entryPoint(): string {
  const source = join(import.meta.dirname, "..", "main.ts");
  return existsSync(source) ? source : join(import.meta.dirname, "..", "main.js");
}

/** Runs the command in a child Node.js process, so every run imports the project's modules afresh. */
export const spawnRunner: CycleRunner = (args, cwd) =>
  new Promise((resolve) => {
    const child = spawn(process.execPath, [entryPoint(), ...args], { cwd });
    child.stdin.end();
    const out: Uint8Array[] = [];
    const err: Uint8Array[] = [];
    child.stdout.on("data", (chunk) => out.push(chunk));
    child.stderr.on("data", (chunk) => err.push(chunk));
    const lines = (chunks: readonly Uint8Array[]): string[] => {
      const decoder = new TextDecoder();
      return chunks.map((chunk) => decoder.decode(chunk, { stream: true })).join("").split(/\r?\n/).filter((line) => line !== "");
    };
    child.on("error", (error) => resolve({ code: 1, out: lines(out), err: [...lines(err), `could not start sdkloom: ${error.message}`] }));
    child.on("close", (code) => resolve({ code: code ?? 1, out: lines(out), err: lines(err) }));
  });

/** fs.watch over the whole project; recursive watching is supported on macOS, Windows and Linux in Node.js 20 and newer. */
export const fsWatcher: Watcher = (dir, onChange) => {
  const watcher = fsWatch(dir, { recursive: true }, (_event, name) => {
    if (typeof name === "string") onChange(name);
  });
  return () => watcher.close();
};

/** The output directories of the project's targets, relative to it, so a build does not trigger the next one. */
async function outDirsOf(io: Io): Promise<readonly string[]> {
  try {
    return buildInMemory(await loadProject(io.cwd, io.config)).targets.map((target) => toPosix(target.outDir).replace(/^\.\//, "").replace(/\/$/, ""));
  } catch {
    // The project does not build yet: the first run reports why; the default output directories are still ignored.
    return [];
  }
}

const shownTrigger = (files: readonly string[]): string =>
  files.length <= MAX_TRIGGER_FILES ? files.join(", ") : `${files.slice(0, MAX_TRIGGER_FILES).join(", ")} and ${files.length - MAX_TRIGGER_FILES} more`;

export async function watchCommand(io: Io, options: WatchOptions): Promise<number> {
  const runner = options.runner ?? spawnRunner;
  const watcher = options.watcher ?? fsWatcher;
  const signal = options.signal ?? io.signal;
  const args = [options.test ? "test" : "build", ...(io.config === undefined ? [] : ["--config", io.config])];
  const command = `sdkloom ${args[0] ?? "build"}`;
  const emit = (event: WatchEvent): void => io.out(JSON.stringify(event));
  let outDirs = await outDirsOf(io);
  let runs = 0;
  let lastOk = true;
  let running: Promise<void> | undefined;
  let queued: string[] | undefined;

  const cycle = async (trigger: readonly string[]): Promise<void> => {
    runs += 1;
    const started = Date.now();
    if (!options.json) io.out(`[watch] ${trigger.length === 0 ? "starting" : `changed: ${shownTrigger(trigger)}`}; running ${command}`);
    const result = await runner(args, io.cwd);
    lastOk = result.code === 0;
    if (options.json) {
      emit({ schemaVersion: WATCH_SCHEMA_VERSION, event: "run", run: runs, command, trigger, ok: lastOk, code: result.code, output: [...result.out, ...result.err] });
    } else {
      result.out.forEach((line) => io.out(line));
      result.err.forEach((line) => io.err(line));
      io.out(lastOk ? `[watch] ok in ${Date.now() - started} ms; waiting for changes (Ctrl-C stops)` : `[watch] failed (exit ${result.code}); fix the problem above and save to run again`);
    }
    outDirs = await outDirsOf(io);
  };

  const schedule = (trigger: readonly string[]): void => {
    if (signal?.aborted === true) return;
    if (running !== undefined) {
      queued = [...new Set([...(queued ?? []), ...trigger])].sort();
      return;
    }
    running = cycle(trigger).finally(() => {
      running = undefined;
      const next = queued;
      queued = undefined;
      if (next !== undefined) schedule(next);
    });
  };

  const changes = debounce<string>(options.debounceMs, (paths) => schedule([...new Set(paths)].sort()));
  if (options.json) emit({ schemaVersion: WATCH_SCHEMA_VERSION, event: "start", command, debounceMs: options.debounceMs });
  else io.out(`[watch] watching ${toPosix(io.cwd)} (debounce ${options.debounceMs} ms); ignoring ${[...IGNORED_DIRECTORIES, ...outDirs].join(", ")}`);
  const stopWatching = watcher(io.cwd, (path) => {
    if (isWatched(path, outDirs)) changes.push(toPosix(path));
  });
  schedule([]);

  await new Promise<void>((resolve) => {
    if (signal === undefined) return;
    if (signal.aborted) resolve();
    else signal.addEventListener("abort", () => resolve());
  });
  stopWatching();
  changes.cancel();
  queued = undefined;
  while (running !== undefined) await running;
  if (options.json) emit({ schemaVersion: WATCH_SCHEMA_VERSION, event: "stop", runs, ok: lastOk });
  else io.out(`[watch] stopped after ${runs} run${runs === 1 ? "" : "s"}`);
  return lastOk ? 0 : 1;
}
