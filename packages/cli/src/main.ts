#!/usr/bin/env node
// The `sdkloom` executable. All logic lives in run.ts, loaded after the resolve hooks are registered: static imports
// are resolved before any module runs, so run.ts is imported dynamically.

import "./resolve-core.ts";

const { run } = await import("./run.ts");

const argv = process.argv.slice(2);
// `sdkloom watch` runs until Ctrl-C: it then stops watching, lets a running build finish and says so. Every other command
// keeps Node's default, which ends the process at once.
const stop = new AbortController();
if (argv.includes("watch")) process.once("SIGINT", () => stop.abort());

process.exitCode = await run(argv, {
  cwd: process.cwd(),
  signal: stop.signal,
  out: (line) => console.log(line),
  err: (line) => console.error(line),
});
