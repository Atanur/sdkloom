// A Python wheel (py3-none-any, or py2-none-any for the Python 2.7 variant) from the generated Python SDK: the package plus .dist-info with METADATA, WHEEL and
// RECORD, the format pip installs without any build step.

import { createHash } from "node:crypto";
import { zip } from "./archive.ts";
import { missingFields, text, type Artifact, type PackageMetadata } from "./metadata.ts";

export interface WheelInput {
  /** Distribution name, e.g. "example-payments". */
  readonly name: string;
  readonly module: string;
  readonly version: string;
  readonly requiresPython: string;
  readonly generator: string;
  /** The Python tag: "py3" by default, "py2" for a package that runs on Python 2.7 only. pip skips wheels whose tag does not match. */
  readonly pythonTag?: "py2" | "py3";
}

/** example-payments → example_payments (PEP 427 file names). */
export function wheelName(name: string): string {
  return name.replace(/[-_.]+/g, "_").toLowerCase();
}

function record(path: string, content: Uint8Array): string {
  return `${path},sha256=${createHash("sha256").update(content).digest("base64url")},${content.length}`;
}

/** A METADATA header value on one line: a newline would end the headers and hide every field after it. */
function header(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

export function pythonWheel(files: ReadonlyMap<string, string>, input: WheelInput, metadata: PackageMetadata): Artifact {
  const distInfo = `${wheelName(input.name)}-${input.version}.dist-info`;
  const readme = files.get("README.md") ?? "";
  const fields = [
    "Metadata-Version: 2.1",
    `Name: ${input.name}`,
    `Version: ${input.version}`,
    ...(metadata.description === undefined ? [] : [`Summary: ${header(metadata.description)}`]),
    ...(metadata.homepage === undefined ? [] : [`Home-page: ${header(metadata.homepage)}`]),
    ...(metadata.authors === undefined || metadata.authors.length === 0 ? [] : [`Author: ${header(metadata.authors.join(", "))}`]),
    ...(metadata.license === undefined ? [] : [`License: ${header(metadata.license)}`]),
    ...(metadata.repository === undefined ? [] : [`Project-URL: Source, ${header(metadata.repository)}`]),
    `Requires-Python: ${input.requiresPython}`,
    "Description-Content-Type: text/markdown",
  ];
  const entries = new Map<string, Uint8Array>();
  for (const [path, content] of files) {
    if (path.startsWith(`${input.module}/`)) entries.set(path, text(content));
  }
  entries.set(`${distInfo}/METADATA`, text(`${fields.join("\n")}\n\n${readme}`));
  entries.set(`${distInfo}/WHEEL`, text(`Wheel-Version: 1.0\nGenerator: ${input.generator}\nRoot-Is-Purelib: true\nTag: ${input.pythonTag ?? "py3"}-none-any\n`));
  const lines = [...entries].sort(([a], [b]) => (a < b ? -1 : 1)).map(([path, content]) => record(path, content));
  entries.set(`${distInfo}/RECORD`, text(`${[...lines, `${distInfo}/RECORD,,`].join("\n")}\n`));
  return {
    fileName: `${wheelName(input.name)}-${input.version}-${input.pythonTag ?? "py3"}-none-any.whl`,
    bytes: zip(entries),
    contents: [...entries.keys()].sort(),
    missing: missingFields(metadata, ["license", "homepage"]),
  };
}
