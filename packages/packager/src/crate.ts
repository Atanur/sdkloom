// A .crate in the layout `cargo package` produces (https://doc.rust-lang.org/cargo/commands/cargo-package.html): a
// gzipped tar with every file under "<name>-<version>/", and the metadata crates.io reads from the publish request.

import { tarGz } from "./archive.ts";
import { missingFields, text, type Artifact, type PackageMetadata } from "./metadata.ts";

const PACKAGE_KEYS: readonly (readonly [keyof PackageMetadata, string])[] = [
  ["homepage", "homepage"],
  ["repository", "repository"],
];

/** A TOML basic string: JSON's escapes are valid TOML, plus DEL; lone surrogates cannot be written and are replaced. */
const toml = (value: string): string => JSON.stringify(value.toWellFormed()).replaceAll("\u007f", "\\u007F");

/** Cargo.toml with the registry metadata (description, license, homepage, repository, authors) filled in. */
export function crateManifest(cargoToml: string, metadata: PackageMetadata): string {
  const lines = cargoToml.split("\n");
  const set = (key: string, value: string): void => {
    const index = lines.findIndex((line) => line.startsWith(`${key} = `));
    if (index >= 0) lines[index] = `${key} = ${value}`;
    else lines.splice(lines.indexOf("[dependencies]") - 1, 0, `${key} = ${value}`);
  };
  if (metadata.description !== undefined) set("description", toml(metadata.description));
  if (metadata.license !== undefined) set("license", toml(metadata.license));
  PACKAGE_KEYS.forEach(([field, key]) => {
    const value = metadata[field];
    if (typeof value === "string") set(key, toml(value));
  });
  if (metadata.authors !== undefined && metadata.authors.length > 0) set("authors", `[${metadata.authors.map(toml).join(", ")}]`);
  return lines.join("\n");
}

export function rustCrate(files: ReadonlyMap<string, string>, name: string, version: string, metadata: PackageMetadata): Artifact {
  const prefix = `${name}-${version}/`;
  const entries = new Map(
    [...files].map(([path, content]): [string, Uint8Array] => [`${prefix}${path}`, text(path === "Cargo.toml" ? crateManifest(content, metadata) : content)]),
  );
  return { fileName: `${name}-${version}.crate`, bytes: tarGz(entries), contents: [...entries.keys()].sort(), missing: missingFields(metadata, ["description", "license"]) };
}
