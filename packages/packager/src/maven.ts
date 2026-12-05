// A Maven Central bundle: pom, jar, sources jar and javadoc jar under the repository layout, each with md5 and sha1
// checksums (and .asc signatures when given), zipped the way the Central Portal upload API expects.

import { createHash } from "node:crypto";
import { zip } from "./archive.ts";
import { missingFields, text, type Artifact, type PackageMetadata } from "./metadata.ts";

export interface MavenInput {
  readonly groupId: string;
  readonly artifactId: string;
  readonly version: string;
  readonly javaPackage: string;
  readonly pom: string;
  /** Compiled classes by path, e.g. "com/acme/payments/PaymentsClient.class". */
  readonly classes: ReadonlyMap<string, Uint8Array>;
  /** Java sources by path relative to src/main/java. */
  readonly sources: ReadonlyMap<string, string>;
  /** Generated Javadoc HTML by path. */
  readonly javadoc: ReadonlyMap<string, Uint8Array>;
  /** Detached ASCII-armoured signatures by file name, e.g. "payments-1.0.0.jar" → "-----BEGIN PGP SIGNATURE…". */
  readonly signatures?: ReadonlyMap<string, string>;
}

function xml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

/** Adds what Central requires (url, licenses, developers, scm) to the generated pom. */
export function publishablePom(pom: string, artifactId: string, metadata: PackageMetadata): string {
  const extra = [
    `    <name>${xml(artifactId)}</name>`,
    ...(metadata.homepage === undefined ? [] : [`    <url>${xml(metadata.homepage)}</url>`]),
    ...(metadata.license === undefined ? [] : ["    <licenses>", "        <license>", `            <name>${xml(metadata.license)}</name>`, "        </license>", "    </licenses>"]),
    ...(metadata.authors === undefined || metadata.authors.length === 0
      ? []
      : ["    <developers>", ...metadata.authors.flatMap((author) => ["        <developer>", `            <name>${xml(author)}</name>`, "        </developer>"]), "    </developers>"]),
    ...(metadata.repository === undefined ? [] : ["    <scm>", `        <url>${xml(metadata.repository)}</url>`, `        <connection>scm:git:${xml(metadata.repository)}</connection>`, "    </scm>"]),
  ];
  return pom.replace("    <packaging>jar</packaging>", ["    <packaging>jar</packaging>", ...extra].join("\n"));
}

function jar(entries: ReadonlyMap<string, Uint8Array>, javaPackage: string): Uint8Array {
  const manifest = `Manifest-Version: 1.0\r\nCreated-By: sdkloom\r\nAutomatic-Module-Name: ${javaPackage}\r\n\r\n`;
  return zip(new Map([["META-INF/MANIFEST.MF", text(manifest)], ...entries]));
}

const hex = (algorithm: "md5" | "sha1", content: Uint8Array): string => createHash(algorithm).update(content).digest("hex");

/** The four files Central needs, by file name; sign these (deterministic, so signing before bundling is safe). */
export function mavenFiles(input: MavenInput, metadata: PackageMetadata): Map<string, Uint8Array> {
  const name = `${input.artifactId}-${input.version}`;
  return new Map<string, Uint8Array>([
    [`${name}.pom`, text(publishablePom(input.pom, input.artifactId, metadata))],
    [`${name}.jar`, jar(input.classes, input.javaPackage)],
    [`${name}-sources.jar`, jar(new Map([...input.sources].map(([path, source]) => [path, text(source)])), input.javaPackage)],
    [`${name}-javadoc.jar`, jar(input.javadoc, input.javaPackage)],
  ]);
}

export function mavenBundle(input: MavenInput, metadata: PackageMetadata): Artifact {
  const base = `${input.groupId.replaceAll(".", "/")}/${input.artifactId}/${input.version}`;
  const name = `${input.artifactId}-${input.version}`;
  const files = mavenFiles(input, metadata);
  const entries = new Map<string, Uint8Array>();
  for (const [file, content] of files) {
    entries.set(`${base}/${file}`, content);
    entries.set(`${base}/${file}.md5`, text(hex("md5", content)));
    entries.set(`${base}/${file}.sha1`, text(hex("sha1", content)));
    const signature = input.signatures?.get(file);
    if (signature !== undefined) entries.set(`${base}/${file}.asc`, text(signature));
  }
  const unsigned = input.signatures === undefined || [...files.keys()].some((file) => !input.signatures?.has(file));
  return {
    fileName: `${name}-bundle.zip`,
    bytes: zip(entries),
    contents: [...entries.keys()].sort(),
    missing: [...missingFields(metadata, ["license", "homepage", "repository", "authors"]), ...(unsigned ? ["signatures"] : [])],
  };
}

/** The files Central wants signed, in the bundle's naming. */
export function filesToSign(input: Pick<MavenInput, "artifactId" | "version">): string[] {
  const name = `${input.artifactId}-${input.version}`;
  return [`${name}.pom`, `${name}.jar`, `${name}-sources.jar`, `${name}-javadoc.jar`];
}
