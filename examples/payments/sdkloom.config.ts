import { defineConfig } from "@sdkloom/core";

export default defineConfig({
  name: "payments",
  version: "0.1.0",
  source: "sdk/index.ts",
  targets: {
    typescript: { package: "@example/payments" },
    python: { package: "example-payments", module: "payments", async: true, variants: { py27: {} } },
    java: { package: "com.example.payments", variants: { jdk8: {} } },
    go: { module: "example.com/payments" },
    rust: { crate: "example-payments", async: true },
    csharp: { package: "Example.Payments" },
  },
});
