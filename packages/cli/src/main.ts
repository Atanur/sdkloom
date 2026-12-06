#!/usr/bin/env node
// The `sdkloom` executable. All logic lives in run.ts.

import "./resolve-core.ts";
import { run } from "./run.ts";

process.exitCode = await run(process.argv.slice(2), {
  cwd: process.cwd(),
  out: (line) => console.log(line),
  err: (line) => console.error(line),
});
