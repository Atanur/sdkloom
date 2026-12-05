import { defineConfig } from "@sdkloom/core";

export default defineConfig({
  name: "payments",
  version: "0.1.0",
  source: "sdk/index.ts",
  targets: {
    typescript: { package: "@example/payments" },
    python: { package: "example-payments", module: "payments" },
    java: { package: "com.example.payments", variants: { jdk8: {} } },
  },
});
