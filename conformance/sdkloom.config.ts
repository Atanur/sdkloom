import { defineConfig } from "@sdkloom/core";

// The SDK the shared conformance cases (conformance/cases) run against, built for all six targets.
export default defineConfig({
  name: "conformance",
  version: "0.1.0",
  source: "sdk/index.ts",
  scenarios: "cases",
  targets: {
    typescript: { package: "@sdkloom/conformance-api" },
    python: { package: "sdkloom-conformance-api", module: "conformance_api" },
    java: { package: "dev.sdkloom.conformance" },
    go: { module: "example.com/conformance" },
    rust: { crate: "sdkloom-conformance-api" },
    csharp: { package: "Sdkloom.Conformance" },
  },
});
