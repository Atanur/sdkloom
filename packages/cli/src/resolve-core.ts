// Lets an SDK project outside this repository import @sdkloom/core without installing it: when the project's own
// node_modules has no copy, the one next to this command is used. Loaded first by main.ts, and with --import by the
// processes that run the author's TypeScript tests.

import { registerHooks } from "node:module";

const CORE = "@sdkloom/core";

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error: unknown) {
      if (specifier !== CORE && !specifier.startsWith(`${CORE}/`)) throw error;
      return nextResolve(specifier, { ...context, parentURL: import.meta.url });
    }
  },
});
