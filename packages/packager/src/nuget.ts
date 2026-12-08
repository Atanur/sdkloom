// A .nupkg (https://learn.microsoft.com/en-us/nuget/reference/nuspec): an OPC zip with the .nuspec, the compiled
// library (and its XML documentation) under lib/<framework>/ and the README. Assembled here rather than by `dotnet pack`, whose core-properties part
// gets a random name, so the same SDK always gives the same bytes.

import { zip } from "./archive.ts";
import { missingFields, text, type Artifact, type PackageMetadata } from "./metadata.ts";

export interface NuGetInput {
  readonly id: string;
  readonly version: string;
  /** e.g. "netstandard2.1". */
  readonly framework: string;
  /** The compiled library, named <id>.dll. */
  readonly library: Uint8Array;
  /** The XML documentation file the compiler wrote next to the library (<id>.xml), when there is one. */
  readonly documentation?: Uint8Array;
  readonly readme: string;
}

/** XML text: escaped, without the control characters XML 1.0 does not allow. */
function xml(value: string): string {
  return value
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "")
    .toWellFormed().replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

export function nuspec(input: NuGetInput, metadata: PackageMetadata): string {
  const element = (name: string, value: string | undefined): string[] => (value === undefined ? [] : [`    <${name}>${xml(value)}</${name}>`]);
  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<package xmlns="http://schemas.microsoft.com/packaging/2013/05/nuspec.xsd">',
    "  <metadata>",
    ...element("id", input.id),
    ...element("version", input.version),
    ...element("authors", metadata.authors === undefined || metadata.authors.length === 0 ? input.id : metadata.authors.join(", ")),
    ...element("description", metadata.description ?? input.id),
    ...(metadata.license === undefined ? [] : [`    <license type="expression">${xml(metadata.license)}</license>`]),
    ...element("projectUrl", metadata.homepage),
    ...(metadata.repository === undefined ? [] : [`    <repository type="git" url="${xml(metadata.repository)}" />`]),
    "    <readme>README.md</readme>",
    "    <dependencies>",
    `      <group targetFramework="${xml(input.framework === "netstandard2.1" ? ".NETStandard2.1" : input.framework)}" />`,
    "    </dependencies>",
    "  </metadata>",
    "</package>",
    "",
  ].join("\n");
}

const CONTENT_TYPES = [
  '<?xml version="1.0" encoding="utf-8"?>',
  '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
  '  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml" />',
  '  <Default Extension="nuspec" ContentType="application/octet" />',
  '  <Default Extension="dll" ContentType="application/octet" />',
  '  <Default Extension="xml" ContentType="application/octet" />',
  '  <Default Extension="md" ContentType="application/octet" />',
  "</Types>",
  "",
].join("\n");

function relationships(id: string): string {
  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
    `  <Relationship Type="http://schemas.microsoft.com/packaging/2010/07/manifest" Target="/${xml(id)}.nuspec" Id="R0" />`,
    "</Relationships>",
    "",
  ].join("\n");
}

export function nugetPackage(input: NuGetInput, metadata: PackageMetadata): Artifact {
  const entries = new Map<string, Uint8Array>([
    ["[Content_Types].xml", text(CONTENT_TYPES)],
    ["_rels/.rels", text(relationships(input.id))],
    [`${input.id}.nuspec`, text(nuspec(input, metadata))],
    [`lib/${input.framework}/${input.id}.dll`, input.library],
    ...(input.documentation === undefined ? [] : ([[`lib/${input.framework}/${input.id}.xml`, input.documentation]] as [string, Uint8Array][])),
    ["README.md", text(input.readme)],
  ]);
  return { fileName: `${input.id.toLowerCase()}.${input.version}.nupkg`, bytes: zip(entries), contents: [...entries.keys()].sort(), missing: missingFields(metadata, ["license"]) };
}
