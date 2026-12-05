import { defineConfig } from "@sdkloom/core";

export default defineConfig({
  name: "shop",
  version: "0.1.0",
  source: "sdk/index.ts",
  targets: {
    typescript: { package: "@example/shop" },
    python: { package: "example-shop", module: "shop" },
    java: { package: "com.example.shop" },
    go: { module: "example.com/shop" },
    rust: { crate: "example-shop" },
    csharp: { package: "Example.Shop" },
  },
});
