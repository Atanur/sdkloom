import { test } from "node:test";
import assert from "node:assert/strict";
import { capabilitiesFor, selectStrategies, type StrategyRule } from "../src/capabilities.ts";

const JAVA = { "http.client": "11", records: "16", "virtual-threads": "21", lambdas: "8" } as const;

const RULES: readonly StrategyRule[] = [
  { concern: "http", strategy: "java-http-client", requires: ["http.client"] },
  { concern: "http", strategy: "url-connection", requires: [] },
  { concern: "model", strategy: "record", requires: ["records"] },
  { concern: "model", strategy: "final-class", requires: [] },
];

test("capabilitiesFor lists the capabilities available at a version", () => {
  assert.deepEqual([...capabilitiesFor(JAVA, "8")], ["lambdas"]);
  assert.deepEqual([...capabilitiesFor(JAVA, "17")], ["http.client", "lambdas", "records"]);
});

test("selectStrategies picks the first matching rule per concern", () => {
  assert.deepEqual(selectStrategies(RULES, capabilitiesFor(JAVA, "8")), { http: "url-connection", model: "final-class" });
  assert.deepEqual(selectStrategies(RULES, capabilitiesFor(JAVA, "11")), { http: "java-http-client", model: "final-class" });
  assert.deepEqual(selectStrategies(RULES, capabilitiesFor(JAVA, "21")), { http: "java-http-client", model: "record" });
});

test("selectStrategies fails when a concern has no matching rule", () => {
  const rules: readonly StrategyRule[] = [{ concern: "async", strategy: "virtual-threads", requires: ["virtual-threads"] }];

  assert.throws(() => selectStrategies(rules, capabilitiesFor(JAVA, "11")), /no strategy for "async"/);
});

test("selectStrategies rejects rules that require an unknown capability", () => {
  const rules: readonly StrategyRule[] = [{ concern: "http", strategy: "x", requires: ["recrods"] }];

  assert.throws(() => selectStrategies(rules, capabilitiesFor(JAVA, "21"), Object.keys(JAVA)), /unknown capability "recrods"/);
});
