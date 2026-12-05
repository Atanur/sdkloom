// A CycloneDX 1.5 SBOM for a generated SDK: the SDK itself, its zero runtime dependencies, and where its code came from
// (the kit version and the lock's output hash), so the bill of materials is as reproducible as the build.

import { createHash } from "node:crypto";

export interface SbomInput {
  readonly name: string;
  readonly version: string;
  /** Package URL, e.g. "pkg:pypi/example-payments@0.1.0". */
  readonly purl: string;
  readonly license?: string;
  readonly kit: { readonly name: string; readonly version: string };
  readonly lockSha256: string;
  readonly sdkloomVersion: string;
}

export function purl(language: "typescript" | "python" | "java" | "go" | "rust" | "csharp", name: string, version: string, groupId?: string): string {
  if (language === "typescript") return `pkg:npm/${name.replace("@", "%40")}@${version}`;
  // Go module versions carry a "v" (https://github.com/package-url/purl-spec, golang type).
  if (language === "go") return `pkg:golang/${name}@v${version}`;
  if (language === "rust") return `pkg:cargo/${name}@${version}`;
  if (language === "csharp") return `pkg:nuget/${name}@${version}`;
  if (language === "python") return `pkg:pypi/${name.toLowerCase().replace(/[-_.]+/g, "-")}@${version}`;
  return `pkg:maven/${groupId ?? ""}/${name}@${version}`;
}

/** A serial number derived from the content, so the same SDK always gets the same SBOM. */
function serial(seed: string): string {
  const hex = createHash("sha256").update(seed, "utf8").digest("hex");
  return `urn:uuid:${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export function cycloneDx(input: SbomInput): string {
  const component = {
    type: "library",
    "bom-ref": input.purl,
    name: input.name,
    version: input.version,
    purl: input.purl,
    ...(input.license === undefined ? {} : { licenses: [{ license: { id: input.license } }] }),
    properties: [
      { name: "sdkloom:kit", value: `${input.kit.name} ${input.kit.version}` },
      { name: "sdkloom:lock-output-sha256", value: input.lockSha256 },
    ],
  };
  const bom = {
    bomFormat: "CycloneDX",
    specVersion: "1.5",
    serialNumber: serial(`${input.purl} ${input.lockSha256}`),
    version: 1,
    metadata: { tools: [{ name: "sdkloom", version: input.sdkloomVersion }], component },
    components: [],
    dependencies: [{ ref: input.purl, dependsOn: [] }],
  };
  return `${JSON.stringify(bom, null, 2)}\n`;
}
