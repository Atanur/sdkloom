import { defineConfig } from "@sdkloom/core";

export default defineConfig({
  name: "payments",
  version: "0.1.0",
  source: "sdk/index.ts",
  targets: { typescript: { package: "@example/payments" } },
});
