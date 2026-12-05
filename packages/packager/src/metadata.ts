// What registries show about a package, from sdkloom.config.ts. Maven Central rejects a pom without url, license,
// developers and scm, so missing fields are reported before anything is uploaded.

export interface PackageMetadata {
  readonly description?: string;
  /** Project page, e.g. "https://github.com/acme/payments-sdk". */
  readonly homepage?: string;
  /** SPDX license id, e.g. "Apache-2.0". */
  readonly license?: string;
  /** Source repository URL. */
  readonly repository?: string;
  readonly authors?: readonly string[];
}

export interface Artifact {
  /** File name, e.g. "petstore-sdk-0.1.0.tgz". */
  readonly fileName: string;
  readonly bytes: Uint8Array;
  /** Paths inside the archive. */
  readonly contents: readonly string[];
  /** Fields the registry needs that the metadata does not give. */
  readonly missing: readonly string[];
  /** npm only: the package.json as published. */
  readonly manifest?: Readonly<Record<string, unknown>>;
}

export const text = (value: string): Uint8Array => new TextEncoder().encode(value);

export function missingFields(metadata: PackageMetadata, required: readonly (keyof PackageMetadata)[]): string[] {
  return required.filter((key) => {
    const value = metadata[key];
    return value === undefined || (Array.isArray(value) && value.length === 0);
  });
}
