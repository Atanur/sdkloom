// sdkloom watch: debounced runs on change, output directories ignored, one queued run during a run, a clean stop, and a
// stable --json event stream. A fake watcher and runner make the timing deterministic; one test runs a real child build.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { debounce, isWatched, spawnRunner, watchCommand, type CycleRunner, type Watcher } from "../src/commands/watch.ts";
import { run } from "../src/run.ts";

const SCRATCH = join(import.meta.dirname, "..", "..", "..", ".tmp");
const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function project(): string {
  mkdirSync(SCRATCH, { recursive: true });
  return mkdtempSync(join(SCRATCH, "watch-"));
}

/** A watcher the test drives by hand. */
function fakeWatcher(): { readonly watcher: Watcher; readonly change: (path: string) => void; readonly closed: () => boolean } {
  let listener: ((path: string) => void) | undefined;
  let closed = false;
  return {
    watcher: (_dir, onChange) => {
      listener = onChange;
      return () => {
        closed = true;
      };
    },
    change: (path) => listener?.(path),
    closed: () => closed,
  };
}

/** A runner that records its calls and answers with the given exit codes in order (the last repeats). */
function fakeRunner(codes: readonly number[], delayMs = 0): { readonly runner: CycleRunner; readonly calls: string[][] } {
  const calls: string[][] = [];
  return {
    calls,
    runner: async (args) => {
      calls.push([...args]);
      if (delayMs > 0) await wait(delayMs);
      const code = codes[Math.min(calls.length - 1, codes.length - 1)] ?? 0;
      return { code, out: [`run ${calls.length}`], err: code === 0 ? [] : ["sdk/index.ts: something is wrong"] };
    },
  };
}

function capture(cwd: string, signal: AbortSignal): { readonly io: Parameters<typeof watchCommand>[0]; readonly out: string[]; readonly err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return { io: { cwd, out: (line) => out.push(line), err: (line) => err.push(line), signal }, out, err };
}

test("output, dependency and editor scratch paths never start a run; sources do", () => {
  assert.equal(isWatched("sdk/index.ts"), true);
  assert.equal(isWatched("sdkloom.config.ts"), true);
  assert.equal(isWatched("scenarios/0001.json"), true);
  for (const path of ["generated/typescript/src/index.ts", "dist/a.tgz", "node_modules/x/index.js", ".git/HEAD", "sdk/.index.ts.swp", "sdk/index.ts~", "sdk/.#index.ts", ""]) {
    assert.equal(isWatched(path), false, path);
  }
  assert.equal(isWatched("out/python/x.py", ["out/python"]), false);
  assert.equal(isWatched("out/pythonic.ts", ["out/python"]), true);
});

test("debounce collapses a burst of changes into one call with all of them", async () => {
  const calls: (readonly string[])[] = [];
  const changes = debounce<string>(20, (items) => calls.push(items));

  changes.push("a");
  changes.push("b");
  await wait(5);
  changes.push("c");
  await wait(60);
  changes.push("d");
  changes.cancel();
  await wait(40);

  assert.deepEqual(calls, [["a", "b", "c"]]);
});

test("watch builds once at start, again after a burst of saves, and stops cleanly", async () => {
  const root = project();
  try {
    const stop = new AbortController();
    const { io, out } = capture(root, stop.signal);
    const files = fakeWatcher();
    const { runner, calls } = fakeRunner([0]);

    const done = watchCommand(io, { test: false, json: false, debounceMs: 10, runner, watcher: files.watcher });
    await wait(30);
    files.change("sdk/index.ts");
    files.change("sdk/recipes/retry.ts");
    files.change("generated/typescript/src/index.ts");
    await wait(60);
    stop.abort();
    const code = await done;

    assert.equal(code, 0);
    assert.deepEqual(calls, [["build"], ["build"]]);
    assert.ok(files.closed());
    assert.ok(out.includes("[watch] starting; running sdkloom build"), out.join("\n"));
    assert.ok(out.includes("[watch] changed: sdk/index.ts, sdk/recipes/retry.ts; running sdkloom build"), out.join("\n"));
    assert.ok(out.some((line) => /^\[watch\] ok in \d+ ms; waiting for changes/.test(line)), out.join("\n"));
    assert.equal(out.at(-1), "[watch] stopped after 2 runs");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a change during a run queues exactly one more run; a failure says what to do and sets the exit code", async () => {
  const root = project();
  try {
    const stop = new AbortController();
    const { io, out, err } = capture(root, stop.signal);
    const files = fakeWatcher();
    const { runner, calls } = fakeRunner([0, 1], 40);

    const done = watchCommand(io, { test: true, json: false, debounceMs: 1, runner, watcher: files.watcher });
    await wait(5);
    files.change("sdk/a.ts");
    await wait(5);
    files.change("sdk/b.ts");
    await wait(150);
    stop.abort();
    const code = await done;

    assert.deepEqual(calls, [["test"], ["test"]]);
    assert.ok(out.includes("[watch] changed: sdk/a.ts, sdk/b.ts; running sdkloom test"), out.join("\n"));
    assert.ok(err.includes("sdk/index.ts: something is wrong"));
    assert.ok(out.includes("[watch] failed (exit 1); fix the problem above and save to run again"), out.join("\n"));
    assert.equal(code, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("--json prints one documented event per line: start, each run with its output, stop", async () => {
  const root = project();
  try {
    const stop = new AbortController();
    const { io, out } = capture(root, stop.signal);
    const files = fakeWatcher();
    const { runner } = fakeRunner([1, 0]);

    const done = watchCommand(io, { test: false, json: true, debounceMs: 5, runner, watcher: files.watcher });
    await wait(20);
    files.change("sdk/index.ts");
    await wait(40);
    stop.abort();
    await done;

    assert.deepEqual(out.map((line) => JSON.parse(line) as unknown), [
      { schemaVersion: 1, event: "start", command: "sdkloom build", debounceMs: 5 },
      { schemaVersion: 1, event: "run", run: 1, command: "sdkloom build", trigger: [], ok: false, code: 1, output: ["run 1", "sdk/index.ts: something is wrong"] },
      { schemaVersion: 1, event: "run", run: 2, command: "sdkloom build", trigger: ["sdk/index.ts"], ok: true, code: 0, output: ["run 2"] },
      { schemaVersion: 1, event: "stop", runs: 2, ok: true },
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a bad --debounce is a usage error", async () => {
  const err: string[] = [];
  const code = await run(["watch", "--debounce", "soon"], { cwd: SCRATCH, out: () => undefined, err: (line) => err.push(line) });

  assert.equal(code, 2);
  assert.match(err[0] ?? "", /--debounce must be a whole number of milliseconds, not soon/);
});

test("the real runner builds the project in a child process, so it sees every edit", async () => {
  const root = project();
  try {
    assert.equal(await run(["init", "--empty"], { cwd: root, out: () => undefined, err: () => undefined }), 0);

    const built = await spawnRunner(["build"], root);
    writeFileSync(join(root, "sdk", "index.ts"), 'import { sdk } from "@sdkloom/core";\nexport default sdk("Bad name!", { servers: { production: "https://a.test" }, operations: {} });\n');
    const broken = await spawnRunner(["build"], root);

    assert.equal(built.code, 0, built.err.join("\n"));
    assert.ok(built.out.some((line) => line.startsWith("built generated/typescript")), built.out.join("\n"));
    assert.equal(broken.code, 1);
    assert.ok(broken.err.some((line) => /name/.test(line)), broken.err.join("\n"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
