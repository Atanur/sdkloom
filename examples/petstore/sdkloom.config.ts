import { defineConfig } from "@sdkloom/core";

export default defineConfig({
  name: "petstore",
  version: "0.1.0",
  source: "sdk/index.ts",
  targets: { typescript: { package: "petstore-sdk" }, python: { package: "petstore-sdk" }, java: { package: "com.example.petstore" } },
});
