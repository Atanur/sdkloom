#!/usr/bin/env node
// The `sdkloom` executable. All logic lives in run.ts, loaded after the resolve hooks are registered: static imports
// are resolved before any module runs, so run.ts is imported dynamically.

import "./resolve-core.ts";

const { run } = await import("./run.ts");

process.exitCode = await run(process.argv.slice(2), {
  cwd: process.cwd(),
  out: (line) => console.log(line),
  err: (line) => console.error(line),
});
