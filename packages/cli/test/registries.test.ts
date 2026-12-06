import { test } from "node:test";
import assert from "node:assert/strict";
import { registryUrl } from "../src/registries.ts";

const env = process.env as unknown as Record<string, string | undefined>;


test("registryUrl requires HTTPS, with an explicit localhost opt-in for tests", () => {
  const saved = env["SDKLOOM_ALLOW_INSECURE_REGISTRY"];
  try {
    delete env["SDKLOOM_ALLOW_INSECURE_REGISTRY"];
    assert.throws(() => registryUrl("http://127.0.0.1:8080", "test registry", "https://example.test"), /must use HTTPS/);
    assert.throws(() => registryUrl("http://registry.example.test", "test registry", "https://example.test"), /must use HTTPS/);
    assert.equal(registryUrl("https://registry.example.test/", "test registry", "https://example.test"), "https://registry.example.test");
    env["SDKLOOM_ALLOW_INSECURE_REGISTRY"] = "1";
    assert.equal(registryUrl("http://127.0.0.1:8080/", "test registry", "https://example.test"), "http://127.0.0.1:8080");
    assert.throws(() => registryUrl("http://registry.example.test", "test registry", "https://example.test"), /must use HTTPS/);
  } finally {
    if (saved === undefined) delete env["SDKLOOM_ALLOW_INSECURE_REGISTRY"];
    else env["SDKLOOM_ALLOW_INSECURE_REGISTRY"] = saved;
  }
});
