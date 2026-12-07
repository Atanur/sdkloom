// Synthetic observations and policies for the release gate tests: no toolchain is involved.

import type { Outcome } from "@sdkloom/conformance";
import { GATE_POLICY_VERSION, type GateObservation, type GatePolicy } from "../src/gate.ts";

export type ObservedTarget = GateObservation["targets"][number];

export function policyOf(targets: GatePolicy["targets"], require: Partial<GatePolicy["require"]> = {}): GatePolicy {
  return { version: GATE_POLICY_VERSION, targets, require: { scenarios: true, authorTests: true, zeroSkips: true, ...require } };
}

/** A target with the given versions installed or not ("3.8" → label "<name>@3.8"). */
export function targetOf(name: string, versions: Readonly<Record<string, boolean>>, extra: Partial<ObservedTarget> = {}): ObservedTarget {
  return {
    name,
    language: name,
    async: false,
    runtimes: Object.entries(versions).map(([version, installed]) => ({ label: `${name}@${version}`, installed })),
    authorTestFiles: 1,
    authorTestsPassed: true,
    ...extra,
  };
}

/** Every scenario passes on every installed column of every target, unless `outcomes` says otherwise. */
export function observationOf(targets: readonly ObservedTarget[], scenarios: readonly string[], outcomes: Readonly<Record<string, Outcome>> = {}, rest: Partial<GateObservation> = {}): GateObservation {
  const results = new Map<string, Outcome>();
  for (const target of targets) {
    for (const runtime of target.runtimes.filter((item) => item.installed)) {
      for (const column of target.async ? [runtime.label, `${runtime.label}+async`] : [runtime.label]) {
        scenarios.forEach((id) => results.set(`${column}:${id}`, "pass"));
      }
    }
  }
  Object.entries(outcomes).forEach(([key, outcome]) => results.set(key, outcome));
  return { targets, scenarios, schemaSamples: [], scenarioResults: results, schemaResults: new Map(), skippedTests: [], ...rest };
}
